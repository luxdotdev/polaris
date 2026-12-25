import { Command, CommandId, type Constellation, type SessionId } from "@polaris/protocol";
import {
  Context,
  Deferred,
  Effect,
  Fiber,
  Predicate,
  Semaphore,
  Stream,
  SubscriptionRef,
} from "effect";
import type { EventStore } from "../store/EventStore.ts";
import type { ReadModel } from "../store/model.ts";
import type { InputSender } from "./pausedInput.ts";

type Store = EventStore["Service"];

interface Lock {
  semaphore: Semaphore.Semaphore;
  users: number;
  queued: boolean;
}

interface Boundaries {
  readonly locks: Map<SessionId, Lock>;
  readonly inputs: Map<SessionId, Lock>;
  readonly startupWaiters: Map<SessionId, Deferred.Deferred<void>>;
  remote: (sessionId: SessionId) => Effect.Effect<ReadonlyArray<Constellation>>;
  remoteHasGraphs: ((sessionId: SessionId) => boolean) | null;
  remoteChanges:
    | ((sessionId: SessionId) => Effect.Effect<SubscriptionRef.SubscriptionRef<number>>)
    | null;
}

const stores = new WeakMap<Store, Boundaries>();

const boundaries = (store: Store) => {
  let value = stores.get(store);

  if (value === undefined) {
    value = {
      locks: new Map(),
      inputs: new Map(),
      startupWaiters: new Map(),
      remote: () => Effect.succeed([]),
      remoteHasGraphs: () => false,
      remoteChanges: null,
    };
    stores.set(store, value);
  }

  return value;
};

/** The worker Host supplies its durable assignment mirrors to the same input gate. */
export const registerStartupGraphs = (
  store: Store,
  remote: Boundaries["remote"],
  changes: Boundaries["remoteChanges"] = null,
  hasGraphs: Boundaries["remoteHasGraphs"] = null
) => {
  const value = boundaries(store);
  value.remote = remote;
  value.remoteChanges = changes;
  value.remoteHasGraphs = hasGraphs;
};

/** The graphs other Hosts own that `sessionId` works for here, as this Host last mirrored them. */
export const mirroredGraphs = (store: Store, sessionId: SessionId) =>
  boundaries(store).remote(sessionId);

/** Commands that start a Turn: they wait at the session's boundary and need worker admission. */
export const TURN_COMMANDS = [
  "SendTurn",
  "Continue",
  "Retry",
  "SendFeedback",
  "RunShellCommand",
  "CompactSession",
] as const;

const isInput = Command.isAnyOf([...TURN_COMMANDS, "EditQueuedTurn", "ResumeQueue", "Steer"]);

/** Why `sender` may not give a worker input now: its Constellation is paused; null when it may. */
export const pausedInputRefusal = (
  model: ReadModel,
  sessionId: SessionId,
  sender: InputSender,
  mirrors: ReadonlyArray<Constellation> = []
): string | null => {
  if (model.constellations.size === 0 && mirrors.length === 0) return null;

  // SAFETY: this literal resolves to the bundled module typed below.
  // oxlint-disable-next-line typescript/no-require-imports -- A decision is synchronous; a Daemon with no Constellation doesn't load it.
  const rule = require("./pausedInput.ts") as typeof import("./pausedInput.ts");

  return rule.pausedInputRefusal(model, sessionId, sender, mirrors);
};

/** `pausedInputRefusal` for a Command; null for one that gives a session no input. */
export const pausedCommandRefusal = (
  model: ReadModel,
  command: Command,
  sender: InputSender,
  mirrors: ReadonlyArray<Constellation> = []
): string | null =>
  isInput(command) ? pausedInputRefusal(model, command.sessionId, sender, mirrors) : null;

/** Resolves when an owner's mirror for `sessionId` next changes; null when none can. */
export const nextMirrorChange = Effect.fnUntraced(function* (store: Store, sessionId: SessionId) {
  const changes = boundaries(store).remoteChanges;

  if (changes === null) return null;
  const versions = yield* changes(sessionId);
  const version = yield* SubscriptionRef.get(versions);

  return SubscriptionRef.changes(versions).pipe(
    Stream.filter((value) => value !== version),
    Stream.take(1),
    Stream.runDrain
  );
});

export class SessionInputContended extends Context.Reference<
  ((sessionId: SessionId) => Effect.Effect<void>) | undefined
>("polaris/daemon/engine/SessionInputContended", { defaultValue: () => undefined }) {}

const observeQueued = <A, E, R>(operation: Effect.Effect<A, E, R>, observe: Effect.Effect<void>) =>
  Effect.gen(function* () {
    // The fresh fiber runs into the held semaphore before the observer publishes.
    const waiting = yield* operation.pipe(Effect.forkChild({ startImmediately: true }));
    yield* observe;

    return yield* Fiber.join(waiting);
  });

const serially = <A, E, R>(
  locks: Map<SessionId, Lock>,
  sessionId: SessionId,
  effect: Effect.Effect<A, E, R>,
  observe?: (sessionId: SessionId) => Effect.Effect<void>
) =>
  Effect.suspend(() => {
    let lock = locks.get(sessionId);

    if (lock === undefined) {
      lock = { semaphore: Semaphore.makeUnsafe(1), users: 0, queued: false };
      locks.set(sessionId, lock);
    }

    const current = lock;
    const contended = current.users++ > 0;
    const guarded = current.semaphore.withPermit(effect);

    return (
      observe === undefined || !contended ? guarded : observeQueued(guarded, observe(sessionId))
    ).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          current.users--;

          if (current.users === 0) locks.delete(sessionId);
        })
      )
    );
  });

/** Startup holds this gate through readiness, retirement, commit and brief submission. */
export const withSessionBoundary = <A, E, R>(
  store: Store,
  sessionId: SessionId,
  effect: Effect.Effect<A, E, R>
) => serially(boundaries(store).locks, sessionId, effect);

/** A receipt-only startup commit wakes its Session's active input waiter. */
export const notifyStartupReceipt = Effect.fnUntraced(function* (
  store: Store,
  sessionId: SessionId
) {
  const waiter = boundaries(store).startupWaiters.get(sessionId);

  if (waiter !== undefined) yield* Deferred.succeed(waiter, undefined);
});

const startupReceiptChanges = (store: Store, sessionId: SessionId) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const waiter = Deferred.makeUnsafe<void>();
      boundaries(store).startupWaiters.set(sessionId, waiter);

      return waiter;
    }),
    () => Effect.sync(() => boundaries(store).startupWaiters.delete(sessionId))
  );

const pendingStartup = Effect.fnUntraced(function* (
  store: Store,
  sessionId: SessionId,
  graphs: ReadonlyArray<Constellation>
) {
  if (graphs.length === 0) return false;
  const model = yield* store.model;

  const session = model.sessions.get(sessionId)?.session;

  if (session?.state === "failed" || session?.state === "archived") return false;

  for (const graph of graphs) {
    if (graph.state === "completed" || graph.state === "archived") continue;
    const attempt = graph.attempts.findLast((a) => a.sessionId === sessionId);

    if (
      attempt?.state !== "working" ||
      graph.attempts.findLast((a) => a.taskId === attempt.taskId)?.id !== attempt.id ||
      model.constellations.get(graph.id)?.stale.has(attempt.id)
    )
      continue;

    if (
      session?.worktreeSetup?.status === "failed" &&
      session.worktreeSetup.id.startsWith(`${attempt.id}:setup:`)
    )
      continue;

    const started = yield* store
      .hasCommandReceipt(CommandId.make(`${attempt.id}:start`))
      .pipe(Effect.orDie);

    const failed = yield* store
      .hasCommandReceipt(CommandId.make(`${attempt.id}:startup-failed`))
      .pipe(Effect.orDie);

    if (!started && !failed) return true;
  }

  return false;
});

/** New input keeps FIFO order; Steer uses the running Turn directly in Dispatcher. */
export const withSessionInput = <A, E, R>(
  store: Store,
  sessionId: SessionId,
  effect: Effect.Effect<A, E, R>,
  ready?: Effect.Effect<boolean>
) =>
  Effect.gen(function* () {
    const observe = yield* SessionInputContended;
    const joinedQueue = boundaries(store).inputs.get(sessionId)?.queued === true;

    return yield* serially(
      boundaries(store).inputs,
      sessionId,
      Effect.gen(function* () {
        const graphs = Effect.gen(function* () {
          return (yield* store.startupGraphs(sessionId)).concat(
            yield* boundaries(store).remote(sessionId)
          );
        });

        let queuedForTurn =
          joinedQueue ||
          boundaries(store).inputs.get(sessionId)?.queued === true ||
          (yield* store.hasQueuedInput(sessionId));

        const commitUnderBoundary = Effect.gen(function* () {
          if (yield* pendingStartup(store, sessionId, yield* graphs)) {
            queuedForTurn = true;

            return null;
          }

          queuedForTurn ||= yield* store.hasQueuedInput(sessionId);

          if (queuedForTurn && ready !== undefined && !(yield* ready)) return null;
          const value = yield* effect;

          if (queuedForTurn && ready !== undefined) yield* store.markQueuedInput(sessionId);

          return { value };
        });

        const checkStartup = Effect.gen(function* () {
          // Check before taking the startup lock, which may be held while an old Turn runs.
          const pending = yield* pendingStartup(store, sessionId, yield* graphs);
          queuedForTurn ||= pending;
          const queue = boundaries(store).inputs.get(sessionId);

          if (queue !== undefined) queue.queued ||= queuedForTurn;

          return pending ? null : yield* withSessionBoundary(store, sessionId, commitUnderBoundary);
        });

        const ordinaryInput = () =>
          !queuedForTurn &&
          store.hasStartupGraphs?.(sessionId) === false &&
          store.hasQueuedInputNow?.(sessionId) === false &&
          boundaries(store).remoteHasGraphs?.(sessionId) === false;

        const committedInput = Effect.map(effect, (value) => ({ value }));

        const tryCommit = Effect.suspend(() =>
          ordinaryInput()
            ? withSessionBoundary(
                store,
                sessionId,
                Effect.suspend(() => (ordinaryInput() ? committedInput : commitUnderBoundary))
              )
            : checkStartup
        );

        // Ordinary input needs no subscription; subscribe and recheck only after a blocked attempt.
        const immediate = yield* Effect.scoped(tryCommit);

        if (immediate !== null) return immediate.value;

        while (true) {
          const result = yield* Effect.scoped(
            Effect.gen(function* () {
              const feed = yield* store.subscribe({
                sessionId,
                includeConstellation: true,
                filter: (item) => Predicate.isTagged(item, "Event"),
              });

              const receiptChanged = yield* startupReceiptChanges(store, sessionId);
              const remoteChanges = boundaries(store).remoteChanges;
              const changes = remoteChanges === null ? null : yield* remoteChanges(sessionId);

              const version = changes === null ? 0 : yield* SubscriptionRef.get(changes);

              const committed = yield* tryCommit;

              if (committed !== null) return committed;
              yield* Effect.raceFirst(
                Effect.raceFirst(
                  feed.pipe(Stream.take(1), Stream.runDrain),
                  Deferred.await(receiptChanged)
                ),
                changes === null
                  ? Effect.never
                  : SubscriptionRef.changes(changes).pipe(
                      Stream.filter((value) => value !== version),
                      Stream.take(1),
                      Stream.runDrain
                    )
              );

              return null;
            })
          );

          if (result !== null) return result.value;
        }
      }),
      observe
    );
  });
