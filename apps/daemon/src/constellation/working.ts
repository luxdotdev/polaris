import {
  type Attempt,
  type AttemptId,
  type ConstellationId,
  CommandId,
  type SessionId,
  type DomainEvent,
} from "@polaris/protocol";
import { Cause, Deferred, Effect, Exit, Layer, Predicate, Scope, Stream } from "effect";
import {
  cancelWorkerAdmissionWait,
  clearClosedWorkerAdmission,
  registerWorkerAdmission,
  registerWorkerAdmissionSource,
  workerBusy,
} from "../resources/workerAdmission.ts";
import type { StartupAbandoned } from "./composition/startupAbandoned.ts";
import { limitHeld } from "./liveness/limitHeld.ts";
import { graphEvent } from "../store/constellation.ts";
import { currentLocalAssignment } from "../store/startupSessions.ts";
import { EventStore } from "../store/EventStore.ts";
import { pauseHoldsStartup } from "./userPause.ts";
import { ConstellationRuntime, type ConstellationRuntimeService } from "./runtime.ts";

export interface WorkingAttemptHooks<E> {
  readonly runtime: ConstellationRuntimeService;
  readonly ownsAttempt?: (attempt: Attempt) => boolean;
  /** HostResources.acquireWorker; the slot belongs to a replaceable admission scope. */
  readonly acquireWorker: (sessionId: SessionId) => Effect.Effect<void, E, Scope.Scope>;
  /** Commit the title/first prompt via the Session machine and pass its Harness attachment. */
  readonly startWorker: (attempt: Attempt) => Effect.Effect<void | "paused", E | StartupAbandoned>;
  /** Resume from the durable startup receipt or interruption proof. */
  readonly resumeWorker: (attempt: Attempt) => Effect.Effect<void | "paused", E | StartupAbandoned>;
  readonly eventCommitted?: (event: DomainEvent) => Effect.Effect<void>;
  readonly failed: (attempt: Attempt, error: E) => Effect.Effect<void>;
}

const waitForResume = (store: EventStore["Service"], id: ConstellationId) =>
  Effect.scoped(
    Effect.gen(function* () {
      const events = yield* store.subscribe({
        filter: (item) =>
          Predicate.isTagged(item, "Event") &&
          Predicate.isTagged(item.envelope.event, "ConstellationStateChanged") &&
          item.envelope.event.constellationId === id,
      });

      if ((yield* store.model).constellations.get(id)?.graph.state === "paused")
        yield* events.pipe(Stream.take(1), Stream.runDrain);
    })
  );

/** FIFO slot waits run after commit; Claim, settle and shutdown close the working scope. */
export const workingAttemptsLayer = <E>(hooks: WorkingAttemptHooks<E>) =>
  Layer.effect(
    ConstellationRuntime,
    Effect.gen(function* () {
      const store = yield* EventStore;
      const parent = yield* Scope.Scope;
      yield* registerWorkerAdmissionSource(
        store,
        parent,
        (sessionId) =>
          Effect.gen(function* () {
            const graphs = yield* store.startupGraphs(sessionId);

            if (graphs.length === 0) return false;
            const model = yield* store.model;

            return graphs.some(
              (graph) =>
                currentLocalAssignment(model, sessionId, graph.id, hooks.ownsAttempt) !== null
            );
          }),
        (sessionId) => store.hasStartupGraphs?.(sessionId) !== false
      );

      const working = new Map<
        AttemptId,
        {
          scope: Scope.Closeable;
          sessionId: SessionId;
          observe: (event: DomainEvent) => Effect.Effect<void>;
        }
      >();

      const close = Effect.fnUntraced(function* (id: AttemptId) {
        const entry = working.get(id);

        if (entry === undefined) {
          for (const record of (yield* store.model).constellations.values()) {
            const attempt = record.graph.attempts.find((a) => a.id === id);

            if (attempt !== undefined) yield* cancelWorkerAdmissionWait(store, attempt.sessionId);
          }

          return;
        }

        working.delete(id);
        yield* Scope.close(entry.scope, Exit.void);
        yield* clearClosedWorkerAdmission(store, entry.sessionId);
      });

      let sequence = 0;
      const ready = yield* Deferred.make<void>();

      // A completed or archived Constellation's workers hold no slot, whatever their Attempt's state.
      const closeEnded = Effect.fnUntraced(function* (event: DomainEvent) {
        if (
          Predicate.isTagged(event, "ConstellationStateChanged") &&
          (event.state === "completed" || event.state === "archived")
        ) {
          const record = (yield* store.model).constellations.get(event.constellationId);

          for (const attempt of record?.graph.attempts ?? []) yield* close(attempt.id);
        }

        if (Predicate.isTagged(event, "SessionStateChanged") && event.state === "archived") {
          for (const record of (yield* store.model).constellations.values())
            for (const attempt of record.graph.attempts)
              if (attempt.sessionId === event.sessionId) yield* close(attempt.id);
        }
      });

      const committed = Effect.fnUntraced(function* (event: DomainEvent) {
        if (hooks.eventCommitted !== undefined) yield* hooks.eventCommitted(event);

        yield* closeEnded(event);

        for (const entry of working.values()) yield* entry.observe(event);

        const graph = graphEvent(event);

        if (graph === null || !("attemptId" in graph)) return;

        if (
          Predicate.isTagged(graph, "AttemptClaimed") ||
          Predicate.isTagged(graph, "AttemptAccepted") ||
          Predicate.isTagged(graph, "AttemptRejected") ||
          Predicate.isTagged(graph, "AttemptSettled")
        )
          yield* close(graph.attemptId);
      });

      const observe = Effect.scoped(
        Effect.gen(function* () {
          const subscription = yield* store.subscribe({
            filter: (item) =>
              Predicate.isTagged(item, "Event") &&
              (graphEvent(item.envelope.event) !== null ||
                Predicate.isTagged(item.envelope.event, "SessionStateChanged") ||
                Predicate.isTagged(item.envelope.event, "TurnEnded") ||
                Predicate.isTagged(item.envelope.event, "SessionBackgroundTasksChanged") ||
                Predicate.isTagged(item.envelope.event, "SubagentStarted") ||
                Predicate.isTagged(item.envelope.event, "SubagentEnded")),
          });

          const cut = (yield* store.model).sequence;

          const replay = yield* store
            .readEvents({ after: sequence, upTo: cut, sessionId: null })
            .pipe(Effect.orDie);

          const suffix = [...replay];

          for (const record of (yield* store.model).constellations.values())
            suffix.push(
              ...(yield* store
                .readConstellationEvents({
                  constellationId: record.graph.id,
                  after: sequence,
                  upTo: cut,
                })
                .pipe(Effect.orDie))
            );
          const ordered = new Map(suffix.map((envelope) => [envelope.sequence, envelope]));

          for (const envelope of [...ordered.values()].sort((a, b) => a.sequence - b.sequence))
            yield* committed(envelope.event);
          sequence = cut;
          yield* Deferred.succeed(ready, undefined);
          yield* subscription.pipe(
            Stream.runForEach(
              Effect.fnUntraced(function* (item) {
                if (!Predicate.isTagged(item, "Event") || item.envelope.sequence <= sequence)
                  return;
                yield* committed(item.envelope.event);
                sequence = item.envelope.sequence;
              })
            )
          );
        })
      );

      // A bounded subscriber can close under load; replay the missed suffix before listening again.
      // A replay that dies (an event this Daemon can't decode) fails startup rather than parking it.
      yield* observe.pipe(
        Effect.forever,
        Effect.onError((cause) =>
          Effect.flatMap(Deferred.failCause(ready, cause), (startup) =>
            startup || Cause.hasInterruptsOnly(cause)
              ? Effect.void
              : Effect.logError("Constellation event observation stopped", cause)
          )
        ),
        Effect.forkIn(parent)
      );
      yield* Deferred.await(ready);

      const start = Effect.fnUntraced(function* (attempt: Attempt, resume: boolean) {
        if (hooks.ownsAttempt?.(attempt) === false) return;
        const model = yield* store.model;

        const graph = [...model.constellations.values()].find((record) =>
          record.graph.attempts.some((a) => a.id === attempt.id)
        )?.graph;

        const current = graph?.attempts.find((a) => a.id === attempt.id);

        // An archived worker session runs no Turn, so it must not take a slot back on restart.
        if (
          graph === undefined ||
          graph.state === "completed" ||
          graph.state === "archived" ||
          (current?.state !== "working" && current?.state !== "blocked") ||
          working.has(attempt.id) ||
          model.sessions.get(attempt.sessionId)?.session.state === "archived"
        )
          return;
        const scope = yield* Scope.fork(parent);

        let abandoned = false;
        let heldByPause = false;

        const currentGraph = Effect.map(
          store.model,
          (model) => model.constellations.get(graph.id)?.graph
        );

        const mayRelease = Effect.map(store.model, (model) => {
          const active = model.constellations.get(graph.id)?.graph;
          const current = active?.attempts.find((a) => a.id === attempt.id);
          const session = model.sessions.get(attempt.sessionId);

          return (
            (heldByPause || limitHeld(session) || abandoned || current?.state === "blocked") &&
            !workerBusy(session)
          );
        });

        const admission = yield* registerWorkerAdmission(
          store,
          attempt.sessionId,
          scope,
          hooks.acquireWorker(attempt.sessionId),
          mayRelease,
          () => ({ attemptId: attempt.id, mirrored: false, eligible: !abandoned })
        ).pipe(Effect.catchTag("WorkerAdmissionClosed", () => Effect.succeed(undefined)));

        if (admission === undefined) return;

        working.set(attempt.id, {
          scope,
          sessionId: attempt.sessionId,
          observe: admission.observe,
        });

        const run = Effect.gen(function* () {
          if (!(yield* mayRelease) && !(yield* admission.ensure)) return;
          const latest = yield* currentGraph;

          if (
            latest === undefined ||
            latest.state === "completed" ||
            latest.state === "archived" ||
            !latest.attempts.some(
              (a) => a.id === attempt.id && (a.state === "working" || a.state === "blocked")
            )
          )
            return;

          if (pauseHoldsStartup(latest, attempt.id)) return "paused" as const;

          return yield* resume ? hooks.resumeWorker(attempt) : hooks.startWorker(attempt);
        });

        yield* Effect.gen(function* () {
          while (true) {
            const latest = yield* currentGraph;

            const result =
              latest !== undefined && pauseHoldsStartup(latest, attempt.id) ? "paused" : yield* run;

            heldByPause = result === "paused";
            yield* admission.suspend;

            if (!heldByPause) return;
            yield* waitForResume(store, graph.id);
            heldByPause = false;
          }
        }).pipe(
          Effect.provideService(Scope.Scope, scope),
          Effect.catchTag("StartupAbandoned", () =>
            Effect.sync(() => {
              abandoned = true;
            }).pipe(Effect.andThen(admission.suspend))
          ),
          Effect.catch((error) =>
            Effect.andThen(
              Effect.flatMap(store.model, (model) =>
                [...model.constellations.values()].some(
                  (r) =>
                    r.graph.state !== "completed" &&
                    r.graph.state !== "archived" &&
                    r.graph.attempts.findLast((a) => a.taskId === attempt.taskId)?.id ===
                      attempt.id &&
                    r.graph.attempts.some(
                      (a) => a.id === attempt.id && (a.state === "working" || a.state === "blocked")
                    )
                )
                  ? admission.retire
                  : Effect.void
              ),
              Effect.andThen(
                hooks.failed(attempt, error),
                close(attempt.id).pipe(Effect.forkIn(parent), Effect.asVoid)
              )
            )
          ),
          Effect.forkIn(scope)
        );
      });

      return {
        prepare: hooks.runtime.prepare,
        resumeWorking: Effect.fnUntraced(function* () {
          yield* hooks.runtime.resumeWorking();

          for (const record of (yield* store.model).constellations.values()) {
            if (record.graph.state === "completed" || record.graph.state === "archived") continue;

            for (const attempt of record.graph.attempts)
              if (attempt.state === "working" || attempt.state === "blocked")
                yield* start(attempt, true);
          }
        }),
        restartStartup: Effect.fnUntraced(function* (attemptId: AttemptId) {
          const attempt = [...(yield* store.model).constellations.values()]
            .filter((r) => r.graph.state !== "completed" && r.graph.state !== "archived")
            .flatMap((r) => r.graph.attempts)
            .find((a) => a.id === attemptId);

          if (attempt?.state !== "working" || hooks.ownsAttempt?.(attempt) === false) return false;

          for (const receipt of ["start", "startup-failed"])
            if (
              yield* store
                .hasCommandReceipt(CommandId.make(`${attemptId}:${receipt}`))
                .pipe(Effect.orDie)
            )
              return false;

          // The same path a Daemon restart takes: a fresh slot, then the brief exactly once.
          yield* close(attemptId);
          yield* start(attempt, true);

          return true;
        }),
        afterCommit: Effect.fnUntraced(function* (binding, command, envelopes) {
          yield* hooks.runtime.afterCommit(binding, command, envelopes);

          for (const { event } of envelopes) {
            const graph = graphEvent(event);

            if (
              graph !== null &&
              (Predicate.isTagged(graph, "AttemptClaimed") ||
                Predicate.isTagged(graph, "AttemptAccepted") ||
                Predicate.isTagged(graph, "AttemptRejected") ||
                Predicate.isTagged(graph, "AttemptSettled"))
            )
              yield* close(graph.attemptId);

            if (Predicate.isTagged(event, "AttemptStarted")) yield* start(event.attempt, false);
          }
        }) satisfies ConstellationRuntimeService["afterCommit"],
      };
    })
  );
