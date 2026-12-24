import { limitHeld } from "../liveness/limitHeld.ts";
import { resolveTurnOwner } from "../liveness/turnOwner.ts";
import { WORKER_ARCHIVED } from "../delivery/failures.ts";
import type { SessionRecord } from "../../store/model.ts";
import { reportAttemptEnd, withResetTime } from "./endReport.ts";
import {
  CommandId,
  type DomainEvent,
  type Attempt,
  type AttemptId,
  type ConstellationId,
  type RemoteAttemptEnd,
  type RemoteWorkerAssignment,
  type ConstellationTransferError,
} from "@polaris/protocol";
import {
  Effect,
  Exit,
  Layer,
  Match,
  Option,
  Scope,
  Predicate,
  Semaphore,
  Stream,
  SubscriptionRef,
} from "effect";
import type { StartupAbandoned } from "../composition/startupAbandoned.ts";
import { EventStore } from "../../store/EventStore.ts";
import {
  cancelWorkerAdmissionWait,
  registerWorkerAdmission,
  registerWorkerAdmissionSource,
  workerBusy,
  workerResetEligibilityChanged,
} from "../../resources/workerAdmission.ts";
import { UsageIndex } from "../../usage/service.ts";
import { HostResources } from "../../resources/index.ts";
import { McpTokens } from "../../mcp/index.ts";
import type { AttemptRevocation } from "../../mcp/revocation.ts";
import { ConstellationOwner } from "../runtime.ts";
import { pauseHoldsStartup } from "../userPause.ts";
import { workerEnvironment, type WorkerEnvironment } from "../host.ts";
import { TransferStorage } from "./storage.ts";
import { RemoteWorkers, type RemoteWorkerHooks } from "./assignments.ts";
import { assignmentAttempt } from "./outbox.ts";

export interface RemoteWorkingHooks<E, R> {
  readonly prepare: RemoteWorkerHooks["prepare"];
  readonly start: (
    assignment: RemoteWorkerAssignment,
    env: Readonly<WorkerEnvironment>
  ) => Effect.Effect<void | "paused", E | StartupAbandoned, R>;
  readonly resume: (
    assignment: RemoteWorkerAssignment,
    env: Readonly<WorkerEnvironment>
  ) => Effect.Effect<void | "paused", E | StartupAbandoned, R>;
  /** Its slot is already released; the hook tells the Lead's Host why. */
  readonly failed: (
    attempt: Attempt,
    error: E | ConstellationTransferError | import("@polaris/protocol").ResourceError
  ) => Effect.Effect<void, never, R>;
}

const retainsAssignment = (attempt: Attempt) =>
  attempt.state === "working" || attempt.state === "blocked";

/** Why a remote Attempt's binding closes, as the owner's events would say. */
const attemptRevocation = (state: Attempt["state"]): AttemptRevocation =>
  Match.value(state).pipe(
    Match.when("accepted", (): AttemptRevocation => "accepted"),
    Match.when("rejected", (): AttemptRevocation => "sent-back"),
    Match.orElse((): AttemptRevocation => "settled")
  );

export interface RemoteWorkerProbe {
  readonly scopeOpen: boolean;
  readonly workerBegun: boolean;
}

const probes = new WeakMap<EventStore["Service"], (id: AttemptId) => RemoteWorkerProbe | null>();

/** For model tests: the published working entry of an Attempt, or null when none is. */
export const remoteWorkerProbe = (store: EventStore["Service"], id: AttemptId) =>
  probes.get(store)?.(id) ?? null;

/** Why this Attempt's worker can run no further Turn, or null while it can. */
const workerEnd = (record: SessionRecord | undefined, id: AttemptId): RemoteAttemptEnd | null => {
  if (record?.session.state === "archived") return WORKER_ARCHIVED;
  const last = record?.turns.at(-1);

  if (record?.session.state !== "failed" || last?.status !== "failed") return null;
  const owner = resolveTurnOwner(last);

  return owner.kind === "attempt" && owner.attemptId === id
    ? { outcome: "failed", reason: record.session.lastError || "The worker Harness failed" }
    : null;
};

/** Worker assignments follow remote mirrors and locally queued Claims, without committing owner events here. */
export const remoteWorkingAttemptsLayer = <E, R>(hooks: RemoteWorkingHooks<E, R>) =>
  Layer.effect(
    RemoteWorkers,
    Effect.gen(function* () {
      const store = yield* EventStore;
      const resources = yield* HostResources;
      const tokens = yield* McpTokens;
      const storage = yield* TransferStorage;
      const hostId = yield* ConstellationOwner;
      const parent = yield* Effect.scope;
      const usage = yield* Effect.serviceOption(UsageIndex);
      const planLimits = Option.isSome(usage) ? usage.value.planLimits : Effect.succeed([]);
      const context = yield* Effect.context<R>();

      const unmount = store.setTurnAttemptSource?.(
        (sessionId) => storage.currentMirror(sessionId, hostId)?.attempt.id ?? null
      );

      if (unmount) yield* Scope.addFinalizer(parent, Effect.sync(unmount));
      yield* registerWorkerAdmissionSource(
        store,
        parent,
        (sessionId) => Effect.sync(() => storage.currentMirror(sessionId, hostId) !== null),
        (sessionId) => storage.hasAssignmentsForSession?.(sessionId) !== false
      );
      const started = new Set<AttemptId>();
      // Scopes whose worker fiber has run, for the probe below.
      const begun = new WeakSet<Scope.Scope>();
      probes.set(store, (id) => {
        const entry = working.get(id);

        if (entry === undefined) return null;

        return {
          scopeOpen: !Predicate.isTagged(entry.scope.state, "Closed"),
          workerBegun: begun.has(entry.scope),
        };
      });
      yield* Scope.addFinalizer(
        parent,
        Effect.sync(() => probes.delete(store))
      );
      // Starts and stops run one at a time, so a working scope is never forked twice (ENG-1451).
      const serial = yield* Semaphore.make(1);

      const working = new Map<
        AttemptId,
        {
          attempt: Attempt;
          scope: Scope.Closeable;
          updateReset: (open: boolean) => Effect.Effect<void>;
          suspend: Effect.Effect<void>;
          observe: (event: DomainEvent) => Effect.Effect<void>;
          /** Refuse this worker's further input until its assignment ends. */
          retire: Effect.Effect<void>;
        }
      >();

      const stopLocked = Effect.fnUntraced(function* (id: AttemptId) {
        // Unpublished and closed as one step, so an interrupt never leaves a scope no stop can find.
        yield* Effect.uninterruptible(
          Effect.suspend(() => {
            const entry = working.get(id);
            working.delete(id);

            return entry === undefined ? Effect.void : Scope.close(entry.scope, Exit.void);
          })
        );

        const assignment = (yield* storage.assignments.pipe(Effect.orDie)).find(
          (a) => a.attemptId === id
        );

        if (assignment !== undefined)
          yield* cancelWorkerAdmissionWait(store, assignmentAttempt(assignment).sessionId);
      });

      const stop = (id: AttemptId) => serial.withPermits(1)(stopLocked(id));

      // A late stop from an old scope's fiber leaves a newer scope for the same Attempt running.
      const stopOwn = (id: AttemptId, scope: Scope.Closeable) =>
        serial.withPermits(1)(
          Effect.suspend(() => {
            const current = working.get(id);

            return current === undefined || current.scope === scope ? stopLocked(id) : Effect.void;
          })
        );

      /** A worker that can't go on gives its slot back, and the Lead's Host hears why. */
      const endLocked = Effect.fnUntraced(function* (attempt: Attempt) {
        const end = workerEnd((yield* store.model).sessions.get(attempt.sessionId), attempt.id);

        if (end === null) return false;
        yield* working.get(attempt.id)?.retire ?? Effect.void;
        yield* stopLocked(attempt.id);
        yield* withResetTime(end, attempt.sessionId, planLimits).pipe(
          Effect.flatMap((dated) => reportAttemptEnd(attempt.id, dated)),
          Effect.provideService(EventStore, store),
          Effect.provideService(TransferStorage, storage),
          Effect.provideService(ConstellationOwner, hostId),
          Effect.catchCause((cause) =>
            Effect.logError(`The end of remote worker ${attempt.id} was not queued`, cause)
          )
        );

        return true;
      });

      const startLocked = Effect.fnUntraced(function* (
        assignment: RemoteWorkerAssignment,
        resume: boolean
      ) {
        const attempt = assignmentAttempt(assignment);
        const latest = assignment.graph.attempts.findLast((a) => a.taskId === attempt.taskId);

        if (
          attempt.hostId !== hostId ||
          !retainsAssignment(attempt) ||
          latest?.id !== attempt.id ||
          assignment.graph.state === "completed" ||
          assignment.graph.state === "archived"
        ) {
          yield* stopLocked(attempt.id);

          if (
            (attempt.state !== "review" && attempt.state !== "blocked") ||
            assignment.graph.state === "archived"
          )
            yield* tokens
              .revokeAttempt(attempt.id, attemptRevocation(attempt.state))
              .pipe(Effect.orDie);

          return;
        }

        if ((yield* storage.claimedAttempts).has(attempt.id)) {
          yield* stopLocked(attempt.id);

          return;
        }

        if (yield* endLocked(attempt)) return;

        const existing = working.get(attempt.id);

        const eligibleAt = (graph: typeof assignment.graph, worker: typeof attempt) =>
          graph.state !== "paused" && worker.state === "working";

        if (existing !== undefined) {
          yield* existing.updateReset(eligibleAt(assignment.graph, attempt));
          yield* existing.suspend;

          return;
        }

        const currentAssignment = Effect.map(
          storage.assignments.pipe(Effect.orDie),
          (assignments) =>
            assignments.find(
              (a) =>
                a.attemptId === assignment.attemptId &&
                a.graph.id === assignment.graph.id &&
                a.graph.hostId === assignment.graph.hostId &&
                assignmentAttempt(a).sessionId === attempt.sessionId
            )
        );

        let abandoned = false;
        let heldByPause = false;
        let resetAllowed = eligibleAt(assignment.graph, attempt);

        const mayRelease = Effect.gen(function* () {
          const current = yield* currentAssignment;

          const session = (yield* store.model).sessions.get(attempt.sessionId);

          return (
            current !== undefined &&
            (heldByPause ||
              limitHeld(session) ||
              abandoned ||
              assignmentAttempt(current).state === "blocked") &&
            !workerBusy(session)
          );
        });

        const register = (scope: Scope.Scope) =>
          Effect.gen(function* () {
            if (retainsAssignment(attempt))
              yield* tokens
                .continueWorker(attempt.sessionId, assignment.graph.id, attempt.id)
                .pipe(Effect.orDie);

            return yield* registerWorkerAdmission(
              store,
              attempt.sessionId,
              scope,
              resources.acquireWorker(attempt.sessionId),
              mayRelease,
              (purpose) => {
                const current = storage.currentMirror(attempt.sessionId, hostId);

                if (
                  current?.attempt.id !== attempt.id ||
                  current.graph.id !== assignment.graph.id ||
                  current.graph.hostId !== assignment.graph.hostId
                )
                  return null;

                return {
                  attemptId: attempt.id,
                  mirrored: true,
                  eligible:
                    !abandoned &&
                    (purpose === "native" || eligibleAt(current.graph, current.attempt)),
                };
              }
            );
          });

        const runWorker = (
          scope: Scope.Closeable,
          admission: Effect.Success<ReturnType<typeof register>>
        ) =>
          Effect.gen(function* () {
            begun.add(scope);

            const run = Effect.gen(function* () {
              const initial = yield* currentAssignment;

              if (initial !== undefined && pauseHoldsStartup(initial.graph, attempt.id))
                return "paused" as const;

              if (!(yield* mayRelease) && !(yield* admission.ensure)) return;
              const current = yield* currentAssignment;

              if (current === undefined || !retainsAssignment(assignmentAttempt(current))) {
                yield* stopOwn(attempt.id, scope).pipe(Effect.forkIn(parent), Effect.asVoid);

                return;
              }

              if (pauseHoldsStartup(current.graph, attempt.id)) return "paused" as const;

              const continuing = resume || attempt.state === "blocked" || started.has(attempt.id);
              started.add(attempt.id);

              return yield* (
                continuing
                  ? hooks.resume(current, workerEnvironment(attempt))
                  : hooks.start(current, workerEnvironment(attempt))
              ).pipe(Effect.provide(context));
            });

            while (true) {
              heldByPause = (yield* run) === "paused";
              yield* admission.suspend;

              if (!heldByPause) return;
              const changes = yield* storage.assignmentChanges(attempt.sessionId);
              yield* SubscriptionRef.changes(changes).pipe(
                Stream.filterEffect(() =>
                  Effect.map(
                    currentAssignment,
                    (current) =>
                      current === undefined || !pauseHoldsStartup(current.graph, attempt.id)
                  )
                ),
                Stream.take(1),
                Stream.runDrain
              );
              heldByPause = false;
            }
          }).pipe(
            Effect.catchTag("StartupAbandoned", () =>
              Effect.sync(() => {
                abandoned = true;
              }).pipe(Effect.andThen(admission.suspend))
            ),
            Effect.catch((error) =>
              Effect.flatMap(currentAssignment, (current) =>
                current !== undefined &&
                current.graph.state !== "completed" &&
                current.graph.state !== "archived" &&
                retainsAssignment(assignmentAttempt(current))
                  ? admission.retire
                  : Effect.void
              ).pipe(
                Effect.andThen(hooks.failed(attempt, error).pipe(Effect.provide(context))),
                Effect.andThen(
                  stopOwn(attempt.id, scope).pipe(Effect.forkIn(parent), Effect.asVoid)
                )
              )
            ),
            Scope.provide(scope),
            Effect.forkIn(scope)
          );

        // Registered, published and its worker forked as one step: a retry never finds it without one.
        yield* Effect.uninterruptibleMask((restore) =>
          Effect.gen(function* () {
            const scope = yield* Scope.fork(parent);

            const admission = yield* restore(register(scope)).pipe(
              Effect.onExit((exit) =>
                Exit.isSuccess(exit) ? Effect.void : Scope.close(scope, Exit.void)
              )
            );

            // Forked before it is published, so no published entry is ever without its worker.
            yield* runWorker(scope, admission);
            working.set(attempt.id, {
              attempt,
              scope,
              updateReset: (open) =>
                Effect.suspend(() => {
                  if (open === resetAllowed) return Effect.void;
                  resetAllowed = open;

                  return workerResetEligibilityChanged(store, attempt.sessionId);
                }),
              suspend: admission.suspend,
              observe: admission.observe,
              retire: admission.retire,
            });
          })
        ).pipe(Effect.catchTag("WorkerAdmissionClosed", () => Effect.void));
      });

      const start = (assignment: RemoteWorkerAssignment, resume: boolean) =>
        serial.withPermits(1)(startLocked(assignment, resume));

      const suspend = Effect.gen(function* () {
        for (const entry of working.values()) yield* entry.suspend;
      });

      // Checked against the model, so a replayed event about a worker that went on ends nothing.
      const observeEnd = Effect.fnUntraced(function* (event: DomainEvent) {
        if (
          !Predicate.isTagged(event, "SessionStateChanged") ||
          (event.state !== "archived" && event.state !== "failed")
        )
          return;

        yield* serial.withPermits(1)(
          Effect.gen(function* () {
            const current = storage.currentMirror(event.sessionId, hostId);

            if (current !== null) yield* endLocked(current.attempt);

            // An interrupted mirror can settle an Attempt and leave its worker running here.
            for (const { attempt } of working.values())
              if (attempt.sessionId === event.sessionId) yield* endLocked(attempt);
          })
        );
      });

      let sequence = (yield* store.model).sequence;

      const observe = Effect.scoped(
        Effect.gen(function* () {
          const feed = yield* store.subscribe({
            filter: (item) =>
              Predicate.isTagged(item, "Event") &&
              (Predicate.isTagged(item.envelope.event, "TurnEnded") ||
                Predicate.isTagged(item.envelope.event, "SessionBackgroundTasksChanged") ||
                Predicate.isTagged(item.envelope.event, "SubagentStarted") ||
                Predicate.isTagged(item.envelope.event, "SubagentEnded") ||
                Predicate.isTagged(item.envelope.event, "SessionStateChanged")),
          });

          const cut = (yield* store.model).sequence;

          for (const assignment of yield* storage.assignments.pipe(Effect.orDie)) {
            const entry = working.get(assignment.attemptId);

            if (entry === undefined) continue;

            const suffix = yield* store
              .readEvents({
                after: sequence,
                upTo: cut,
                sessionId: assignmentAttempt(assignment).sessionId,
              })
              .pipe(Effect.orDie);

            for (const envelope of suffix) {
              yield* entry.observe(envelope.event);
              yield* observeEnd(envelope.event);
            }
          }

          sequence = cut;
          yield* suspend;
          yield* feed.pipe(
            Stream.runForEach((item) =>
              Effect.gen(function* () {
                if (Predicate.isTagged(item, "Event") && item.envelope.sequence > sequence) {
                  for (const entry of working.values()) yield* entry.observe(item.envelope.event);
                  yield* observeEnd(item.envelope.event);
                  sequence = item.envelope.sequence;
                }
              })
            )
          );
        })
      );

      yield* observe.pipe(Effect.forever, Effect.forkIn(parent));
      yield* SubscriptionRef.changes(storage.changes).pipe(
        Stream.runForEach(() => suspend),
        Effect.forkIn(parent)
      );

      const restartStartup = Effect.fnUntraced(function* (
        constellationId: ConstellationId,
        attemptId: AttemptId
      ) {
        // Only the named Constellation's worker: a Share on one never restarts another's.
        const assignment = (yield* storage.assignments.pipe(Effect.orDie)).find(
          (a) => a.attemptId === attemptId && a.graph.id === constellationId
        );

        if (assignment === undefined) return false;
        const attempt = assignmentAttempt(assignment);

        if (
          attempt.hostId !== hostId ||
          attempt.state !== "working" ||
          assignment.graph.attempts.findLast((a) => a.taskId === attempt.taskId)?.id !==
            attempt.id ||
          assignment.graph.state === "completed" ||
          assignment.graph.state === "archived" ||
          (yield* storage.claimedAttempts.pipe(Effect.orDie)).has(attempt.id)
        )
          return false;

        for (const receipt of ["start", "startup-failed"])
          if (
            yield* store
              .hasCommandReceipt(CommandId.make(`${attemptId}:${receipt}`))
              .pipe(Effect.orDie)
          )
            return false;

        // The same path a Daemon restart takes: a fresh slot, then the brief exactly once.
        yield* stopLocked(attemptId);
        yield* startLocked(assignment, true).pipe(Effect.orDie);

        return true;
      }, serial.withPermits(1));

      return {
        prepare: hooks.prepare,
        assigned: (assignment) => start(assignment, false),
        resume: (assignment) => start(assignment, true),
        claimed: stop,
        restartStartup,
      } satisfies RemoteWorkerHooks;
    })
  );
