import type { AttemptId, SessionId, DomainEvent } from "@polaris/protocol";
import { Deferred, Effect, Exit, Option, Schema, Scope, Semaphore, Predicate } from "effect";
import type { EventStore } from "../store/EventStore.ts";
import type { SessionRecord } from "../store/model.ts";

type Store = EventStore["Service"];

/** The admission's owning scope closed before it was published, so it never was. */
export class WorkerAdmissionClosed extends Schema.TaggedError<WorkerAdmissionClosed>()(
  "WorkerAdmissionClosed",
  { sessionId: Schema.String }
) {}

export interface ResetAdmission {
  readonly attemptId: AttemptId;
  readonly mirrored: boolean;
  readonly eligible: boolean;
}

interface Admission {
  readonly resetAdmission: (purpose?: "native" | "reset") => ResetAdmission | null;
  readonly pin: Effect.Effect<void>;
  readonly pinStartup: Effect.Effect<void>;
  readonly waitForStartupQuota: Effect.Effect<void>;
  readonly pinReady: Effect.Effect<boolean>;
  readonly enter: Effect.Effect<boolean>;
  readonly leave: Effect.Effect<void>;
}

const closedAdmission: Admission = {
  resetAdmission: () => null,
  pin: Effect.void,
  pinStartup: Effect.void,
  waitForStartupQuota: Effect.void,
  pinReady: Effect.succeed(false),
  enter: Effect.succeed(false),
  leave: Effect.void,
};

const admissions = new WeakMap<Store, Map<SessionId, Admission>>();

const registrations = new WeakMap<Store, Map<SessionId, Deferred.Deferred<Admission>>>();

type ResetListener = (sessionId: SessionId) => Effect.Effect<void>;

const resetListeners = new WeakMap<Store, ResetListener>();

export const watchWorkerResetEligibility = (
  store: Store,
  scope: Scope.Scope,
  listener: ResetListener
) =>
  Effect.gen(function* () {
    resetListeners.set(store, listener);
    yield* Scope.addFinalizer(
      scope,
      Effect.sync(() => {
        if (resetListeners.get(store) === listener) resetListeners.delete(store);
      })
    );
  });

export const workerResetEligibilityChanged = (store: Store, sessionId: SessionId) =>
  Effect.suspend(() => resetListeners.get(store)?.(sessionId) ?? Effect.void);

interface AssignmentSource {
  readonly check: (sessionId: SessionId) => Effect.Effect<boolean>;
  /** False must prove the durable index has no assignment for this Session. */
  readonly relevant: ((sessionId: SessionId) => boolean) | undefined;
}

const sources = new WeakMap<Store, Set<AssignmentSource>>();

/** Mount assignment facts before rebuilding controllers so inputs cannot pass the restart gap. */
export const registerWorkerAdmissionSource = (
  store: Store,
  scope: Scope.Scope,
  check: AssignmentSource["check"],
  relevant?: AssignmentSource["relevant"]
) =>
  Effect.gen(function* () {
    let entries = sources.get(store);

    if (entries === undefined) {
      entries = new Set();
      sources.set(store, entries);
    }

    const source = { check, relevant };
    entries.add(source);
    const current = entries;
    yield* Scope.addFinalizer(
      scope,
      Effect.sync(() => {
        current.delete(source);
      })
    );
  });

const hasAssignment = (store: Store, sessionId: SessionId) =>
  Effect.gen(function* () {
    for (const source of sources.get(store) ?? [])
      if (source.relevant?.(sessionId) !== false && (yield* source.check(sessionId))) return true;

    return false;
  });

const unassigned = (store: Store, sessionId: SessionId) => {
  if (admissions.get(store)?.has(sessionId)) return false;

  for (const source of sources.get(store) ?? [])
    if (source.relevant?.(sessionId) !== false) return false;

  return true;
};

/** A failed assignment fences input only while the durable assignment remains active. */
export const clearClosedWorkerAdmission = (store: Store, sessionId: SessionId) =>
  Effect.gen(function* () {
    const entries = admissions.get(store);

    if (entries?.get(sessionId) !== closedAdmission || (yield* hasAssignment(store, sessionId)))
      return false;

    if (entries.get(sessionId) !== closedAdmission) return false;
    entries.delete(sessionId);

    return true;
  });

const awaitRegistration = (store: Store, sessionId: SessionId) =>
  Effect.suspend(() => {
    const current = admissions.get(store)?.get(sessionId);

    if (current !== undefined) return Effect.succeed(current);
    let waiting = registrations.get(store);

    if (waiting === undefined) {
      waiting = new Map();
      registrations.set(store, waiting);
    }

    let ready = waiting.get(sessionId);

    if (ready === undefined) {
      ready = Deferred.makeUnsafe<Admission>();
      waiting.set(sessionId, ready);
    }

    return Deferred.await(ready);
  });

/** A terminal mirror can retire an input that arrived before its admission controller mounted. */
export const cancelWorkerAdmissionWait = (store: Store, sessionId: SessionId) =>
  Effect.gen(function* () {
    yield* clearClosedWorkerAdmission(store, sessionId);
    const waiting = registrations.get(store);
    const registration = waiting?.get(sessionId);

    if (registration === undefined) return;
    waiting?.delete(sessionId);
    yield* Deferred.succeed(registration, closedAdmission);
  });

/** Foreground and background work retain capacity; only a quiescent blocked wait releases it. */
export const workerBusy = (record: SessionRecord | undefined) =>
  record === undefined ||
  record.turns.some((turn) => turn.status === "working") ||
  record.session.backgroundTasks.length > 0 ||
  record.session.backgroundReportsPending ||
  record.subagents.size > 0;

/** Keep the assignment registered while replacing only its FIFO admission scope. */
export const registerWorkerAdmission = <E>(
  store: Store,
  sessionId: SessionId,
  parent: Scope.Scope,
  acquire: Effect.Effect<void, E, Scope.Scope>,
  mayRelease: Effect.Effect<boolean>,
  resetAdmission: Admission["resetAdmission"] = () => null
) =>
  Effect.gen(function* () {
    const gate = yield* Semaphore.make(1);
    let slot: { scope: Scope.Closeable; ready: Deferred.Deferred<boolean, E> } | undefined;
    let closed = false;
    let pins = 0;
    let startupWaiting = false;

    const record = (yield* store.model).sessions.get(sessionId);

    const background = new Set(
      [...(record?.subagents.values() ?? [])].flatMap((s) => (s.background === true ? [s.id] : []))
    );

    let hasTasks = (record?.session.backgroundTasks.length ?? 0) > 0;
    let reportsPending = background.size > 0 || hasTasks;

    const release = Effect.gen(function* () {
      const previous = slot;
      slot = undefined;

      if (previous === undefined) return;
      yield* Deferred.succeed(previous.ready, false);
      yield* Scope.close(previous.scope, Exit.void);
    });

    const suspend = gate.withPermit(
      Effect.gen(function* () {
        if (pins !== 0 || reportsPending) return;

        const quiescentStartup =
          startupWaiting &&
          slot !== undefined &&
          !(yield* Effect.map(store.model, (model) => workerBusy(model.sessions.get(sessionId))));

        if (quiescentStartup || (yield* mayRelease)) yield* release;
      })
    );

    const ensure = Effect.gen(function* () {
      const current = yield* gate.withPermit(
        Effect.gen(function* () {
          if (closed) return undefined;

          if (slot !== undefined) return slot;
          const scope = yield* Scope.fork(parent);
          const ready = yield* Deferred.make<boolean, E>();
          slot = { scope, ready };
          yield* acquire.pipe(
            Effect.andThen(Deferred.succeed(ready, true)),
            Effect.catch((error) => Deferred.fail(ready, error)),
            Scope.provide(scope),
            Effect.forkIn(scope)
          );

          return slot;
        })
      );

      if (current === undefined) return false;

      // An interrupted input drops its pin on leave; other inputs may still need this slot.
      return yield* Deferred.await(current.ready).pipe(
        Effect.tapError(() =>
          gate.withPermit(
            Effect.gen(function* () {
              if (slot === current) yield* release;
            })
          )
        )
      );
    });

    const admission: Admission = {
      resetAdmission,
      pin: Effect.sync(() => {
        pins++;
      }),
      pinStartup: Effect.sync(() => {
        startupWaiting = false;
        pins++;
      }),
      waitForStartupQuota: Effect.sync(() => {
        startupWaiting = true;
      }).pipe(Effect.andThen(suspend), Effect.uninterruptible),
      pinReady: gate.withPermit(
        Effect.gen(function* () {
          if (closed || slot === undefined) return false;
          const completion = yield* Deferred.poll(slot.ready);

          if (Option.isNone(completion)) return false;
          const ready = yield* completion.value.pipe(Effect.catch(() => Effect.succeed(false)));

          if (ready) pins++;

          return ready;
        })
      ),
      enter: ensure.pipe(Effect.orDie),
      leave: Effect.sync(() => pins--).pipe(Effect.andThen(suspend)),
    };

    let registered = admissions.get(store);

    if (registered === undefined) {
      registered = new Map();
      admissions.set(store, registered);
    }

    const changed = workerResetEligibilityChanged(store, sessionId);
    const entries = registered;

    // Keep failure visible while assigned; replacement or terminal assignment cleanup removes it.
    const retire = gate
      .withPermit(
        Effect.gen(function* () {
          closed = true;

          if (entries.get(sessionId) === admission) entries.set(sessionId, closedAdmission);
          yield* release;
        })
      )
      .pipe(Effect.andThen(changed));

    // Attached first, then published in one synchronous step that sees any close (ENG-1451).
    yield* Effect.uninterruptible(
      Effect.gen(function* () {
        yield* Scope.addFinalizer(
          parent,
          Effect.sync(() => {
            closed = true;

            if (entries.get(sessionId) === admission) entries.delete(sessionId);
          }).pipe(
            Effect.andThen(
              gate.withPermit(
                clearClosedWorkerAdmission(store, sessionId).pipe(Effect.andThen(release))
              )
            ),
            Effect.andThen(changed)
          )
        );

        const published = yield* Effect.sync(() => {
          if (closed || Predicate.isTagged(parent.state, "Closed")) return false;
          entries.set(sessionId, admission);

          return true;
        });

        if (!published) return yield* new WorkerAdmissionClosed({ sessionId });
        const waiting = registrations.get(store);
        const registration = waiting?.get(sessionId);

        if (registration !== undefined) {
          waiting?.delete(sessionId);
          yield* Deferred.succeed(registration, admission);
        }
      })
    );

    const observe = (event: DomainEvent) =>
      Effect.gen(function* () {
        if (
          Predicate.isTagged(event, "SubagentStarted") &&
          event.subagent.sessionId === sessionId &&
          event.subagent.background === true
        ) {
          background.add(event.subagent.id);
          reportsPending = true;
        }

        if (Predicate.isTagged(event, "SubagentEnded") && event.subagent.sessionId === sessionId)
          background.delete(event.subagent.id);

        if (
          Predicate.isTagged(event, "SessionBackgroundTasksChanged") &&
          event.sessionId === sessionId
        ) {
          hasTasks = event.tasks.length > 0;

          if (hasTasks) reportsPending = true;
        }

        if (Predicate.isTagged(event, "TurnEnded") && event.turn.sessionId === sessionId) {
          reportsPending = event.turn.status === "completed" && (hasTasks || background.size > 0);
        }

        if (
          Predicate.isTagged(event, "SessionStateChanged") &&
          event.sessionId === sessionId &&
          ["dormant", "failed", "archived", "limited"].includes(event.state)
        )
          reportsPending = false;
        yield* suspend;
      });

    yield* changed;

    return { ensure, suspend, observe, retire };
  });

export const hasWorkerAdmission = (store: Store, sessionId: SessionId) =>
  admissions.get(store)?.has(sessionId) === true;

/** A live admission, not the closed one that fences a failed assignment. */
export const hasLiveWorkerAdmission = (store: Store, sessionId: SessionId) => {
  const entry = admissions.get(store)?.get(sessionId);

  return entry !== undefined && entry !== closedAdmission;
};

export const resetAdmissionOf = (store: Store, sessionId: SessionId) =>
  admissions.get(store)?.get(sessionId)?.resetAdmission() ?? null;

const noNativePin = () => null;

/** A native Turn is already starting, so it must use an already held slot, never wait in FIFO. */
export const withNativeWorkerAdmission = <E>(
  store: Store,
  sessionId: SessionId,
  record: (pinned: () => ResetAdmission | null) => Effect.Effect<void, E>,
  stop: Effect.Effect<void>
): Effect.Effect<void, E> =>
  Effect.suspend(() => {
    if (unassigned(store, sessionId)) return record(noNativePin);

    return Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const admission = admissions.get(store)?.get(sessionId);

        if (admission === undefined)
          return yield* restore(
            Effect.flatMap(hasAssignment(store, sessionId), (assigned) =>
              assigned ? stop : record(noNativePin)
            )
          );

        if (!(yield* admission.pinReady)) return yield* restore(stop);

        // Retirement or replacement while waiting for the commit lock invalidates this pin.
        const pinned = () =>
          admissions.get(store)?.get(sessionId) === admission
            ? admission.resetAdmission("native")
            : null;

        return yield* restore(record(pinned)).pipe(Effect.ensuring(admission.leave));
      })
    );
  });

type StartupReadiness<E, R> = (onQuota: Effect.Effect<void>) => Effect.Effect<boolean, E, R>;

const runPinned = <A, E, R>(
  admission: Admission,
  effect: Effect.Effect<A, E, R>,
  waitsForQuota?: (result: A) => boolean
) =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const run =
        waitsForQuota === undefined
          ? restore(effect)
          : restore(effect).pipe(
              Effect.tap((result) =>
                waitsForQuota(result) ? admission.waitForStartupQuota : Effect.void
              )
            );

      yield* waitsForQuota === undefined ? admission.pin : admission.pinStartup;

      return yield* restore(admission.enter).pipe(
        Effect.flatMap((ready): Effect.Effect<A | void, E, R> => (ready ? run : Effect.void)),
        Effect.ensuring(admission.leave)
      );
    })
  );

const withAdmission = <A, E, R>(
  store: Store,
  sessionId: SessionId,
  effect: Effect.Effect<A, E, R>,
  waitForRegistration: boolean,
  startup?: { waitsForQuota: (result: A) => boolean; ready: StartupReadiness<E, R> | undefined }
): Effect.Effect<A | void, E, R> => {
  const run = (admission?: Admission) => {
    const pinned =
      admission === undefined ? effect : runPinned(admission, effect, startup?.waitsForQuota);

    const ready = startup?.ready?.(admission?.waitForStartupQuota ?? Effect.void);

    return ready === undefined
      ? pinned
      : Effect.flatMap(ready, (ready): Effect.Effect<A | void, E, R> =>
          ready ? pinned : Effect.void
        );
  };

  return Effect.suspend(() => {
    if (!waitForRegistration && unassigned(store, sessionId)) return run();

    return Effect.gen(function* () {
      if (yield* clearClosedWorkerAdmission(store, sessionId)) return yield* run();

      const admission =
        admissions.get(store)?.get(sessionId) ??
        (waitForRegistration || (yield* hasAssignment(store, sessionId))
          ? yield* awaitRegistration(store, sessionId)
          : undefined);

      return yield* run(admission);
    });
  });
};

/** Pin admission through the atomic delivery commit and its execution side effect. */
export const withWorkerAdmission = <A, E, R>(
  store: Store,
  sessionId: SessionId,
  effect: Effect.Effect<A, E, R>,
  waitForRegistration = false
) => withAdmission(store, sessionId, effect, waitForRegistration);

/** Readiness and the pinned commit both yield a quiescent slot on quota (ADR 0130). */
export const withWorkerStartupAdmission = <A, E, R>(
  store: Store,
  sessionId: SessionId,
  effect: Effect.Effect<A, E, R>,
  waitsForQuota: (result: A) => boolean,
  ready?: StartupReadiness<E, R>
) => withAdmission(store, sessionId, effect, false, { waitsForQuota, ready });
