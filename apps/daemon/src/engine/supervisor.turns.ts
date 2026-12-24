import { DomainEvent, type PermissionMode, type SessionId, TurnId } from "@polaris/protocol";
import { Effect, Option, Predicate, Stream } from "effect";
import { HarnessError, type HarnessDriver, type TurnDelivery } from "../harness/HarnessDriver.ts";
import type { ServiceError } from "../services.ts";
import { LiveItem } from "../store/EventStore.ts";
import type { ReadModel, SessionRecord } from "../store/model.ts";
import type { SessionEffect } from "./session.inputs.ts";
import { userTurn } from "./session.turns.ts";
import { withWorkerAdmission } from "../resources/workerAdmission.ts";
import { logRedactedError, withoutLiveSecrets } from "../secrets/liveRedaction.ts";
import type { EngineRuntime, LiveHarness, SignalResult } from "./runtime.ts";
import { subagentTurnRefusal } from "./sessionGrantPolicy.ts";
import type { TurnToRun } from "./supervisor.ts";
import { attemptRetryGuard } from "./supervisor.retry.ts";

const checkSubagentDriverMode = (driver: HarnessDriver, mode: PermissionMode) => {
  const refusal = driver.capabilities.refusedModes?.[mode];

  return refusal === undefined
    ? Effect.void
    : Effect.fail(new HarnessError({ harness: driver.kind, message: refusal }));
};

/** Called inside the Subagent's reactor lane, including before a queued Turn is delivered. */
export const applySubagentMode = (entry: LiveHarness, mode: PermissionMode) =>
  Effect.gen(function* () {
    if (entry.subagentMode === mode) return;
    yield* checkSubagentDriverMode(entry.driver, mode);
    yield* entry.session.setPermissionMode(mode);
    entry.subagentMode = mode;
  });

export const prepareSubagentMode = (
  driver: HarnessDriver,
  model: ReadModel,
  record: SessionRecord,
  existing: LiveHarness | undefined
) => {
  if (record.session.subagent === undefined) return Effect.void;
  const refusal = subagentTurnRefusal(model, record);

  if (refusal !== null)
    return Effect.fail(new HarnessError({ harness: driver.kind, message: refusal }));
  const mode = record.session.permissionMode;

  return existing === undefined
    ? checkSubagentDriverMode(driver, mode)
    : applySubagentMode(existing, mode);
};

export const turnDelivery = (
  { store, launchingArgvMode }: EngineRuntime["Service"],
  sessionId: SessionId,
  turnId: TurnId
): TurnDelivery => {
  const current = Effect.map(store.model, (model) => model.sessions.get(sessionId));

  const turnFor = (record: SessionRecord | undefined) =>
    record?.turns.find((turn) => turn.id === turnId);

  const stopRequested = Effect.map(current, (record) => {
    const turn = turnFor(record);

    return turn?.status === "working" && turn.interruptRequestedAt != null;
  });

  const permissionMode = Effect.map(store.model, (model) => {
    const record = model.sessions.get(sessionId);
    const turn = turnFor(record);

    return record !== undefined &&
      turn?.status === "working" &&
      turn.interruptRequestedAt == null &&
      (record.session.subagent === undefined || subagentTurnRefusal(model, record) === null)
      ? record.session.permissionMode
      : null;
  });

  return {
    retryGuard: Effect.flatMap(current, (record) => {
      const turn = turnFor(record);

      return turn === undefined
        ? Effect.succeed(null)
        : attemptRetryGuard(store, sessionId, turn.startedAt);
    }),
    canDeliver: Effect.map(permissionMode, (mode) => mode !== null),
    permissionMode,
    selectArgvMode: (mode) => void launchingArgvMode.set(sessionId, { turnId, mode }),
    stopRequested,
    awaitStop: Effect.scoped(
      Effect.gen(function* () {
        const interrupts = yield* store.subscribe({
          sessionId,
          filter: (item) =>
            LiveItem.$is("Event")(item) &&
            DomainEvent.guards.InterruptRequested(item.envelope.event) &&
            item.envelope.event.turnId === turnId,
        });

        // Subscribe before checking the projection so a committed Stop can't fall between them.
        if (yield* stopRequested) return;

        if (Option.isNone(yield* Stream.runHead(interrupts))) yield* Effect.never;
      })
    ),
  };
};

const turnEffect =
  <T extends "runQueuedTurn" | "waitForTurn">(type: T) =>
  (effect: SessionEffect): effect is Extract<SessionEffect, { type: T }> =>
    !Predicate.isString(effect) && effect.type === type;

/** The queued Turn a `harness.turnEnded` signal started, as the supervisor runs it; null without one. */
export const queuedTurnToRun = (sessionId: SessionId, ended: SignalResult): TurnToRun | null => {
  const effect = ended.effects.find(turnEffect("runQueuedTurn"));

  if (effect === undefined || !("envelopes" in ended)) return null;

  for (const { event } of ended.envelopes)
    if (DomainEvent.guards.TurnStarted(event) && event.turn.id === effect.turnId)
      return {
        sessionId,
        turnId: event.turn.id,
        prompt: event.turn.prompt,
        attachments: event.turn.attachments,
      };

  return null;
};

export const waitForTurnEnd = (
  rt: EngineRuntime["Service"],
  sessionId: SessionId,
  turnId: TurnId
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const events = yield* rt.store.subscribe({
        sessionId,
        filter: (item) =>
          LiveItem.$is("Event")(item) &&
          ((DomainEvent.guards.TurnEnded(item.envelope.event) &&
            item.envelope.event.turn.id === turnId) ||
            (DomainEvent.guards.SessionStateChanged(item.envelope.event) &&
              (item.envelope.event.state === "archived" || !rt.live.has(sessionId)))),
      });
      // Subscribe before checking the folded status, so an end between them cannot be missed.

      const record = (yield* rt.store.model).sessions.get(sessionId);

      if (
        record?.turns.find((turn) => turn.id === turnId)?.status === "working" &&
        record.session.state !== "archived" &&
        rt.live.has(sessionId)
      ) {
        const wake = yield* events.pipe(Stream.take(1), Stream.runCollect);

        if (wake.length === 0) return "the Session was deleted or its event stream closed";
      }

      const current = (yield* rt.store.model).sessions.get(sessionId);

      if (current === undefined) return "the Session was deleted";

      if (current.session.state === "archived") return "the session is Archived";

      if (!rt.live.has(sessionId)) return "the Harness exited";

      return null;
    })
  );

const restartUserTurn = (rt: EngineRuntime["Service"], input: TurnToRun, refusal: string | null) =>
  Effect.gen(function* () {
    const id = TurnId.make(`turn_${crypto.randomUUID()}`);
    const at = yield* rt.now;

    const result = yield* rt.signalWith(input.sessionId, (record) => ({
      type: "turn.deliver",
      turn: userTurn(
        record?.session ?? {
          id: input.sessionId,
          turnCount: 0,
          model: null,
          effort: null,
          serviceTier: null,
        },
        { id, prompt: input.prompt, attachments: input.attachments, at }
      ),
      targetTurnId: input.turnId,
      refusal,
    }));

    const waiting = result.effects.find(turnEffect("waitForTurn"));

    const started =
      "envelopes" in result &&
      result.envelopes.some((e) => DomainEvent.guards.TurnStarted(e.event));

    return {
      waiting: waiting?.turnId ?? null,
      started: started ? { ...input, turnId: id, steerExisting: false } : null,
    };
  });

export const refuseUserTurn = (rt: EngineRuntime["Service"], input: TurnToRun, reason: string) =>
  restartUserTurn(rt, input, withoutLiveSecrets(reason)).pipe(Effect.asVoid);

/** Taking the last item and retiring its lane must not yield between the two operations. */
export const takeDeferredTurn = (
  queues: Map<SessionId, Array<TurnToRun>>,
  sessionId: SessionId,
  queue: Array<TurnToRun>
) => {
  const next = queue.shift();

  if (next === undefined && queues.get(sessionId) === queue) queues.delete(sessionId);

  return next;
};

/** Deferred prompts have their own arrival-order lane; only preparation and delivery use the reactor lock. */
export const deferredUserTurns = (
  rt: EngineRuntime["Service"],
  deliver: (input: TurnToRun) => Effect.Effect<boolean, ServiceError>
) => {
  const queues = new Map<SessionId, Array<TurnToRun>>();

  const process = (input: TurnToRun, refusal: string | null) =>
    Effect.gen(function* () {
      if (refusal === null) {
        const delivered = yield* withWorkerAdmission(
          rt.store,
          input.sessionId,
          rt.serially(input.sessionId)(deliver(input))
        );

        if (delivered === undefined) {
          const reason = "its worker admission was retired";
          yield* rt.serially(input.sessionId)(refuseUserTurn(rt, input, reason));

          return reason;
        }

        if (delivered) return yield* waitForTurnEnd(rt, input.sessionId, input.turnId);
      }

      while (true) {
        const next = yield* withWorkerAdmission(
          rt.store,
          input.sessionId,
          rt.serially(input.sessionId)(
            restartUserTurn(rt, input, refusal).pipe(
              Effect.tap((result) =>
                result.started === null ? Effect.void : deliver(result.started)
              )
            )
          )
        );

        if (next === undefined) {
          const reason = refusal ?? "its worker admission was retired";
          yield* rt.serially(input.sessionId)(refuseUserTurn(rt, input, reason));

          return reason;
        }

        if (next.waiting === null) return refusal;
        refusal = yield* waitForTurnEnd(rt, input.sessionId, next.waiting);
      }
    });

  return (input: TurnToRun) =>
    Effect.gen(function* () {
      const existing = queues.get(input.sessionId);

      if (existing !== undefined) {
        existing.push(input);

        return;
      }

      const queue = [input];
      queues.set(input.sessionId, queue);
      yield* Effect.gen(function* () {
        let next: TurnToRun | undefined;
        let refusal: string | null = null;

        while ((next = takeDeferredTurn(queues, input.sessionId, queue)) !== undefined)
          refusal = yield* process(next, refusal).pipe(
            Effect.catchCause((cause) =>
              logRedactedError("delivering a queued prompt failed")(cause).pipe(Effect.as(refusal))
            )
          );
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            if (queues.get(input.sessionId) === queue) queues.delete(input.sessionId);
          })
        ),
        Effect.forkIn(rt.engineScope)
      );
    });
};
