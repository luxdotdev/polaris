import {
  CommandId,
  CommandRejected,
  DomainEvent,
  type Attempt,
  type Constellation,
  type ConstellationFinding,
  type HarnessKind,
  type RemoteAttemptEnd,
  type ResourceError,
  type Task,
  type ConstellationTransferError,
} from "@polaris/protocol";
import { Effect, Match, Predicate, Stream } from "effect";
import { ServiceError } from "../../services.ts";
import { frameLine } from "../delivery/framing.ts";
import { Engine } from "../../engine/Engine.ts";
import { decideSession } from "../../engine/session.ts";
import { withSessionInput, withSessionBoundary } from "../../engine/sessionBoundary.ts";
import {
  withWorkerAdmission,
  withWorkerStartupAdmission,
} from "../../resources/workerAdmission.ts";
import type { ReadModel } from "../../store/model.ts";
import { EventStore } from "../../store/EventStore.ts";
import { ConstellationSessionEffects } from "../delivery/inputs.ts";
import { newTurn, startedTurn, waitForDeliveryReady } from "../delivery/turns.ts";
import { recoverAttempt } from "../recovery.ts";
import { pauseHoldsStartup } from "../userPause.ts";
import {
  RECORDED_STARTUP,
  STARTUP_PAUSED,
  recordAbandonedStartup,
  recordStartupFailure,
  runStartupSetup,
  startupFailureReason,
} from "./startupSetup.ts";
import { prepareStartupPrompt } from "./startupPrompt.ts";
import { StartupAbandoned } from "./startupAbandoned.ts";
import { ConstellationHarness } from "./attachments.ts";
import { refusal } from "../decision.ts";
import { fxWorkerModeFinding } from "../permissionCeiling.ts";
import { startupQuota, type StartupQuota } from "../liveness/startupQuota.ts";
import { setupInterrupted } from "../../engine/session.setup.ts";
import type { WorktreeSetupService } from "../setup/index.ts";

const isWorking = (graph: Constellation, attempt: Attempt) =>
  graph.state !== "completed" &&
  graph.state !== "archived" &&
  graph.attempts.findLast((a) => a.taskId === attempt.taskId)?.id === attempt.id &&
  graph.attempts.some((a) => a.id === attempt.id && a.state === "working");

export const startupState = (graph: Constellation, attempt: Attempt) =>
  isWorking(graph, attempt) ? (pauseHoldsStartup(graph, attempt.id) ? "paused" : true) : false;

type StartupState = ReturnType<typeof startupState>;

type StartupGuard = (model: ReadModel) => Effect.Effect<StartupState>;

const allowStartup: StartupGuard = () => Effect.succeed(true);

const startupRefusal = (findings: ReadonlyArray<ConstellationFinding>) =>
  new ServiceError({
    service: "Constellation",
    message: findings
      .map((finding) => frameLine(`${finding.code} ${finding.message} ${finding.fix}`))
      .join(" "),
  });

const checkLocalStartupMode = (graph: Constellation, harness: HarnessKind, current: ReadModel) => {
  const local = current.constellations.get(graph.id);

  const leadMode =
    local === undefined
      ? undefined
      : current.sessions.get(local.graph.leadSessionId)?.session.permissionMode;

  const unsupported = fxWorkerModeFinding(harness, leadMode);

  return unsupported === null ? Effect.void : Effect.fail(refusal(local, [unsupported]));
};

const startupEligibility = (
  graph: Constellation,
  attempt: Attempt,
  model: ReadModel,
  guard: StartupGuard
) => {
  const local = model.constellations.get(graph.id);
  const state = local?.stale.has(attempt.id) ? false : startupState(local?.graph ?? graph, attempt);

  return state === true ? guard(model) : Effect.succeed(state);
};

/** A worker whose Polaris tools cannot answer would run its whole brief blind: refuse to start it. */
const requireEndpoint = Effect.fnUntraced(function* () {
  if (yield* (yield* ConstellationHarness).probe()) return;

  return yield* new ServiceError({
    service: "Constellation",
    message:
      "The Polaris MCP endpoint did not answer before the first Turn. Dispatch again; if it repeats, restart the Daemon.",
  });
});

/**
 * A restart that stopped this Attempt's deferred setup failed its Session: rerun it now, before
 * readiness. Returns the setup still due at the boundary (none once it reran).
 */
const rerunInterruptedSetup = Effect.fnUntraced(function* (graph: Constellation, attempt: Attempt) {
  const current = (yield* (yield* EventStore).model).sessions.get(attempt.sessionId)?.session;

  if (
    attempt.startupSetup === null ||
    current?.state !== "failed" ||
    !setupInterrupted(current.worktreeSetup) ||
    current.worktreeSetup?.id.startsWith(`${attempt.id}:setup:`) !== true
  )
    return runStartupSetup(graph, attempt);

  yield* runStartupSetup(graph, attempt);

  return Effect.void;
});

const checkFailedReadiness = Effect.fnUntraced(function* (attempt: Attempt) {
  const store = yield* EventStore;
  const session = (yield* store.model).sessions.get(attempt.sessionId)?.session;

  if (session?.state !== "failed") return;

  return yield* new ServiceError({
    service: session.worktreeSetup?.status === "failed" ? "WorktreeSetup" : "Constellation",
    message:
      "Worker Session failed before startup. Repair setup or the Harness and dispatch again.",
  });
});

const start = Effect.fn("Constellation.startAttempt")(function* (
  graph: Constellation,
  attempt: Attempt,
  guard: StartupGuard = allowStartup
) {
  const store = yield* EventStore;
  const task = graph.tasks.find((t) => t.id === attempt.taskId);

  if (task === undefined) return;

  if (yield* store.hasCommandReceipt(CommandId.make(`${attempt.id}:start`)).pipe(Effect.orDie))
    return;

  if (
    yield* store
      .hasCommandReceipt(CommandId.make(`${attempt.id}:startup-failed`))
      .pipe(Effect.orDie)
  ) {
    const failed = (yield* store.model).sessions.get(attempt.sessionId)?.session;

    return yield* new ServiceError({
      service: RECORDED_STARTUP,
      message:
        (failed?.state === "failed" ? failed.lastError : null) ??
        "Worker startup failed. Repair setup and dispatch again.",
    });
  }

  const eligible = yield* startupEligibility(graph, attempt, yield* store.model, guard);

  if (eligible !== true) return eligible === "paused" ? eligible : undefined;

  const setupAtBoundary = yield* rerunInterruptedSetup(graph, attempt);

  const quota = yield* startupQuota(task);

  while (true) {
    const result = yield* withWorkerStartupAdmission(
      store,
      attempt.sessionId,
      launch(graph, attempt, task, guard, quota, setupAtBoundary),
      (result) => result === "quota",
      (onQuota) =>
        waitForDeliveryReady(attempt.sessionId, true, quota, onQuota).pipe(
          Effect.tap((ready) => (ready ? Effect.void : checkFailedReadiness(attempt))),
          Effect.provideService(EventStore, store)
        )
    );

    if (result !== "quota") return result;
  }
});

const STARTUP_QUOTA = "Worker startup is waiting for its plan limit";

const launch = Effect.fnUntraced(function* (
  graph: Constellation,
  attempt: Attempt,
  task: Task,
  guard: StartupGuard,
  quota: StartupQuota,
  setupAtBoundary: Effect.Effect<void, ServiceError, WorktreeSetupService | EventStore>
) {
  const store = yield* EventStore;
  const effects = yield* ConstellationSessionEffects;
  const boundary = yield* store.model;

  const eligible = yield* startupEligibility(graph, attempt, boundary, guard);

  if (eligible !== true) return eligible === "paused" ? eligible : undefined;
  const before = boundary.sessions.get(attempt.sessionId)?.session;

  if (before !== undefined && (yield* quota.blocker(before)) !== null) return "quota" as const;

  yield* requireEndpoint();
  yield* setupAtBoundary;
  // Reopen at the boundary so Existing and Gate Sessions retain their Lead attachment and gain Worker tools.
  yield* effects.retire(attempt.sessionId);

  if (!(yield* store.model).sessions.has(attempt.sessionId)) return;
  const renderPrompt = yield* prepareStartupPrompt(graph, attempt);

  while (true) {
    const done = yield* Effect.scoped(
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const feed = yield* store.subscribe({ sessionId: attempt.sessionId });
          const quotaChanged = yield* quota.watch;

          const result = yield* store
            .commit({
              recordRejection: false,
              internalReceipt: "startup",
              commandId: CommandId.make(`${attempt.id}:start`),
              decide: (current, protect) =>
                Effect.gen(function* () {
                  const record = current.sessions.get(attempt.sessionId);

                  const eligible = yield* startupEligibility(graph, attempt, current, guard);

                  if (record === undefined || eligible !== true)
                    return yield* new CommandRejected({
                      commandId: CommandId.make(`${attempt.id}:start`),
                      reason:
                        eligible === "paused"
                          ? STARTUP_PAUSED
                          : "Worker startup is no longer eligible",
                    });

                  if ((yield* quota.blocker(record.session)) !== null)
                    return yield* new CommandRejected({
                      commandId: CommandId.make(`${attempt.id}:start`),
                      reason: STARTUP_QUOTA,
                    });

                  yield* checkLocalStartupMode(graph, record.session.harness, current);
                  const local = graph.hostId === attempt.hostId;
                  const owner = local ? current.constellations.get(graph.id) : undefined;

                  const { prompt, title } = yield* renderPrompt(
                    owner,
                    task,
                    record.session,
                    protect
                  );

                  const decision = decideSession(record, {
                    type: "turn.send",
                    turn: newTurn(
                      record.session,
                      prompt,
                      new Date().toISOString(),
                      `${attempt.id}:start`
                    ),
                  });

                  // Startup must not enqueue a brief that could start after a Pause.
                  if (decision.rejection !== null || startedTurn(decision.events) === undefined)
                    return yield* new CommandRejected({
                      commandId: CommandId.make(`${attempt.id}:start`),
                      reason: "Worker startup is queued",
                    });

                  return [
                    DomainEvent.cases.SessionRenamed.make({
                      sessionId: attempt.sessionId,
                      title,
                    }),
                    ...decision.events,
                  ];
                }),
            })
            .pipe(
              Effect.catchTag("CommandRejected", (error) =>
                Match.value(error.reason).pipe(
                  Match.when(STARTUP_QUOTA, () => Effect.succeed("quota" as const)),
                  Match.when(STARTUP_PAUSED, () => Effect.succeed("paused" as const)),
                  Match.when("Worker startup is queued", () => Effect.succeed(null)),
                  Match.orElse(() => Effect.succeed(false as const))
                )
              ),
              Effect.catchTag("ServiceError", Effect.die),
              Effect.catchTag("ConstellationRejected", (error) =>
                Effect.fail(startupRefusal(error.findings))
              )
            );

          if (result === "quota" || result === "paused") return result;

          if (result === null) {
            yield* restore(quotaChanged(feed.pipe(Stream.take(1), Stream.runDrain)));

            return false;
          }

          if (result === false) {
            yield* recordAbandonedStartup(attempt);

            return yield* new StartupAbandoned({ attemptId: attempt.id });
          }

          if (Predicate.isTagged(result, "Committed")) {
            const turn = startedTurn(result.envelopes.map((e) => e.event));

            if (turn !== undefined) {
              yield* effects.runTurn(turn, turn.prompt, "new-turn");
              yield* store.markQueuedInput(attempt.sessionId);
            }
          }

          return true;
        })
      )
    );

    if (done === "quota" || done === "paused") return done;

    if (done) return;
  }
});

export const startAttempt = (graph: Constellation, attempt: Attempt, guard = allowStartup) =>
  Effect.flatMap(EventStore, (store) =>
    withSessionBoundary(
      store,
      attempt.sessionId,
      start(graph, attempt, guard).pipe(
        Effect.catchTag("ServiceError", (error) =>
          Effect.gen(function* () {
            if (error.service === RECORDED_STARTUP) return yield* error;

            const outcome = yield* recordStartupFailure(attempt, error, (model) =>
              Effect.map(
                startupEligibility(graph, attempt, model, guard),
                (state) => state === "paused"
              )
            );

            return outcome === "paused" ? outcome : yield* error;
          })
        )
      )
    )
  );

export const resumeAttempt = Effect.fn("Constellation.resumeAttempt")(function* (attempt: Attempt) {
  const store = yield* EventStore;
  const model = yield* store.model;

  const graph = [...model.constellations.values()].find((r) =>
    r.graph.attempts.some((a) => a.id === attempt.id)
  )?.graph;

  const startup = graph === undefined ? false : yield* startPendingAttempt(graph, attempt);

  if (startup) return startup === "paused" ? startup : undefined;

  const engine = yield* Engine;
  const candidate = engine.recoveredTurns.find((c) => c.sessionId === attempt.sessionId);

  if (candidate !== undefined)
    return yield* withWorkerAdmission(
      store,
      attempt.sessionId,
      withSessionInput(store, attempt.sessionId, recoverAttempt(candidate))
    );
});

/** A committed Attempt with no startup receipt must still start after a Daemon restart. */
export const startPendingAttempt = Effect.fn("Constellation.startPendingAttempt")(function* (
  graph: Constellation,
  attempt: Attempt,
  guard: StartupGuard = allowStartup
) {
  const store = yield* EventStore;

  if (yield* store.hasCommandReceipt(CommandId.make(`${attempt.id}:start`)).pipe(Effect.orDie))
    return false;

  if (!(yield* store.model).sessions.has(attempt.sessionId)) return false;

  const eligible = yield* startupEligibility(graph, attempt, yield* store.model, guard);

  if (eligible !== true) return eligible;

  return (yield* startAttempt(graph, attempt, guard)) ?? true;
});

type WorkerError = ResourceError | ConstellationTransferError | ServiceError | StartupAbandoned;

/**
 * A worker that couldn't start or resume holds nothing the Lead can wait for: `settle` ends its
 * Attempt with the reason, here or on the Lead's Host. The slot is already released.
 */
export const workerFailed = <E, R>(
  attempt: Attempt,
  error: WorkerError,
  settle: (end: RemoteAttemptEnd) => Effect.Effect<void, E, R>
) => {
  const failure = Predicate.isTagged(error, "StartupAbandoned")
    ? new ServiceError({
        service: "Constellation",
        message: "Worker startup is no longer eligible",
      })
    : error;

  return Effect.logError(
    `Constellation worker ${attempt.id} startup needs attention`,
    failure
  ).pipe(
    Effect.andThen(settle({ outcome: "failed", reason: startupFailureReason(failure) })),
    Effect.catchCause((cause) =>
      Effect.logError(`Constellation worker ${attempt.id} remains unsettled`, cause)
    )
  );
};
