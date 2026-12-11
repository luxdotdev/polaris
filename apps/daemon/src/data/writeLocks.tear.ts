import { Context, Deferred, Effect, Fiber, Scheduler } from "effect";
import { TaskHostScheduler } from "@anomaly/tear/host";
import { assert, choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import { targetLocks } from "./writeLocks.ts";

type Act =
  | { op: "single"; key: string; fail: boolean }
  | { op: "overlap-warm"; key: string; otherKey: string; failHolder: boolean }
  | { op: "interrupt-holder"; key: string }
  | { op: "interrupt-waiter"; key: string }
  | { op: "interrupt-entering"; key: string; yields: number }
  | { op: "overlap-cold"; keys: ReadonlyArray<string>; failFirst: boolean };

interface Overlap {
  readonly key: string;
  readonly active: number;
  readonly cold: boolean;
}

interface Snap {
  readonly active: Record<string, number>;
  readonly overlaps: ReadonlyArray<Overlap>;
  readonly completed: number;
  readonly failed: number;
  readonly otherRanWhileHeld: number;
  readonly heldLocks: number;
}

interface Reply {
  readonly ok: boolean;
  readonly count: number;
}

function createLockHarness() {
  const sched = new TaskHostScheduler();
  const lock = targetLocks();
  const active = new Map<string, number>();
  const overlaps: Array<Overlap> = [];
  let completed = 0;
  let failed = 0;
  let otherRanWhileHeld = 0;
  let nextDispatcher = 0;

  const effectScheduler: Scheduler.Scheduler = {
    executionMode: "async",
    shouldYield: (fiber) => fiber.currentOpCount >= 4,
    makeDispatcher: () => {
      const label = `fiber-${nextDispatcher++}`;

      return {
        scheduleTask: (task) => {
          void sched.defer(label, task);
        },
        flush: () => {},
      };
    },
  };

  const context = Context.make(Scheduler.Scheduler, effectScheduler).pipe(
    Context.add(Scheduler.MaxOpsBeforeYield, 4)
  );

  const enter = (key: string, cold: boolean) => {
    const now = (active.get(key) ?? 0) + 1;
    active.set(key, now);

    if (now > 1) overlaps.push({ key, active: now, cold });
  };

  const leave = (key: string) => {
    const left = (active.get(key) ?? 1) - 1;

    if (left === 0) active.delete(key);
    else active.set(key, left);
  };

  const work = (key: string, fail: boolean, cold: boolean): Effect.Effect<boolean, string> =>
    Effect.gen(function* () {
      enter(key, cold);
      yield* Effect.yieldNow;

      if (fail) {
        failed += 1;

        return yield* Effect.fail("work-failed");
      }

      completed += 1;

      return true;
    }).pipe(Effect.ensuring(Effect.sync(() => leave(key))));

  const settleWork = (key: string, fail: boolean, cold: boolean): Effect.Effect<boolean> =>
    lock(key, work(key, fail, cold)).pipe(
      Effect.match({ onFailure: () => false, onSuccess: () => true })
    );

  const runWarmOverlap = (
    key: string,
    otherKey: string,
    failHolder: boolean
  ): Effect.Effect<Reply> =>
    Effect.gen(function* () {
      const entered = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();

      const holder = yield* Effect.forkChild(
        lock(
          key,
          Effect.gen(function* () {
            enter(key, false);
            yield* Deferred.succeed(entered, undefined);
            yield* Deferred.await(release);

            if (failHolder) {
              failed += 1;

              return yield* Effect.fail("holder-failed");
            }

            completed += 1;

            return true;
          }).pipe(Effect.ensuring(Effect.sync(() => leave(key))))
        ).pipe(Effect.match({ onFailure: () => false, onSuccess: () => true }))
      );

      yield* Deferred.await(entered);

      const waiter = yield* Effect.forkChild(settleWork(key, false, false));

      // A different key must complete while `key` is held.
      yield* settleWork(otherKey, false, false);

      if ((active.get(key) ?? 0) === 1) otherRanWhileHeld += 1;

      yield* Deferred.succeed(release, undefined);
      const [h, w] = yield* Effect.all([Fiber.join(holder), Fiber.join(waiter)]);

      return { ok: h && w, count: 3 };
    });

  const runInterruptHolder = (key: string): Effect.Effect<Reply> =>
    Effect.gen(function* () {
      const entered = yield* Deferred.make<void>();
      const never = yield* Deferred.make<void>();

      const holder = yield* Effect.forkChild(
        lock(
          key,
          Effect.gen(function* () {
            enter(key, false);
            yield* Deferred.succeed(entered, undefined);
            yield* Deferred.await(never);
          }).pipe(Effect.ensuring(Effect.sync(() => leave(key))))
        )
      );

      yield* Deferred.await(entered);

      const waiter = yield* Effect.forkChild(settleWork(key, false, false));
      yield* Effect.yieldNow;
      yield* Fiber.interrupt(holder);
      const ok = yield* Fiber.join(waiter);

      return { ok, count: 1 };
    });

  const runInterruptWaiter = (key: string): Effect.Effect<Reply> =>
    Effect.gen(function* () {
      const entered = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();

      const holder = yield* Effect.forkChild(
        lock(
          key,
          Effect.gen(function* () {
            enter(key, false);
            yield* Deferred.succeed(entered, undefined);
            yield* Deferred.await(release);
            completed += 1;

            return true;
          }).pipe(Effect.ensuring(Effect.sync(() => leave(key))))
        )
      );

      yield* Deferred.await(entered);

      const waiter = yield* Effect.forkChild(settleWork(key, false, false));
      yield* Effect.yieldNow;
      yield* Fiber.interrupt(waiter);
      yield* Deferred.succeed(release, undefined);
      const ok = yield* Fiber.join(holder);

      return { ok, count: 1 };
    });

  // Cancelled as it takes the lock, after `yields` turns: an idle target must keep no lock.
  const runInterruptEntering = (key: string, yields: number): Effect.Effect<Reply> =>
    Effect.gen(function* () {
      const write = Effect.sync(() => enter(key, false)).pipe(
        Effect.andThen(Effect.yieldNow),
        Effect.ensuring(Effect.sync(() => leave(key)))
      );

      const writer = yield* Effect.forkChild(lock(key, write));

      for (let i = 0; i < yields; i++) yield* Effect.yieldNow;
      yield* Fiber.interrupt(writer);

      return { ok: true, count: 1 };
    });

  const run = (action: Act): Promise<Reply> => {
    let program: Effect.Effect<Reply>;

    if (action.op === "single") {
      program = settleWork(action.key, action.fail, false).pipe(
        Effect.map((ok) => ({ ok, count: 1 }))
      );
    } else if (action.op === "overlap-warm") {
      program = runWarmOverlap(action.key, action.otherKey, action.failHolder);
    } else if (action.op === "interrupt-holder") {
      program = runInterruptHolder(action.key);
    } else if (action.op === "interrupt-waiter") {
      program = runInterruptWaiter(action.key);
    } else if (action.op === "interrupt-entering") {
      program = runInterruptEntering(action.key, action.yields);
    } else {
      program = Effect.all(
        action.keys.map((key, index) => settleWork(key, action.failFirst && index === 0, true)),
        { concurrency: "unbounded" }
      ).pipe(
        Effect.map((results) => ({
          ok: results.every(Boolean),
          count: results.length,
        }))
      );
    }

    return sched.run(() => Effect.runPromiseWith(context)(program));
  };

  const snap = (): Snap => ({
    active: Object.fromEntries(active),
    overlaps: [...overlaps],
    completed,
    failed,
    otherRanWhileHeld,
    heldLocks: lock.held(),
  });

  return { sched, run, snap };
}

type LockHarness = ReturnType<typeof createLockHarness>;

const locksHost = host<LockHarness, Act, Reply, Snap>({
  open: () => createLockHarness(),
  act: (app, action) => app.run(action),
  scheduler: (app) => app.sched,
  observe: (app) => app.snap(),
});

interface State {
  expectedCompleted: number;
  expectedFailed: number;
  expectedCrossKey: number;
}

function expectedReply(action: Act): Reply {
  if (action.op === "single") return { ok: !action.fail, count: 1 };

  if (action.op === "overlap-warm") return { ok: !action.failHolder, count: 3 };

  if (action.op === "overlap-cold") return { ok: !action.failFirst, count: action.keys.length };

  return { ok: true, count: 1 };
}

export default test<Act, State, { locks: typeof locksHost }>({
  id: "data-write-locks",
  maxSteps: 10,
  hosts: { locks: locksHost },
  state: () => ({ expectedCompleted: 0, expectedFailed: 0, expectedCrossKey: 0 }),
  choices(): Choice<Act>[] {
    return [
      choice<Act>({ op: "single", key: "a", fail: false }),
      choice<Act>({ op: "single", key: "a", fail: true }),
      choice<Act>({ op: "overlap-warm", key: "a", otherKey: "b", failHolder: false }, 2),
      choice<Act>({ op: "overlap-warm", key: "a", otherKey: "b", failHolder: true }, 2),
      choice<Act>({ op: "interrupt-holder", key: "a" }, 2),
      choice<Act>({ op: "interrupt-waiter", key: "a" }, 2),
      ...[0, 1, 2, 3, 5].map((yields) =>
        choice<Act>({ op: "interrupt-entering", key: "a", yields })
      ),
      choice<Act>({ op: "overlap-cold", keys: ["a", "a"], failFirst: false }, 2),
      choice<Act>({ op: "overlap-cold", keys: ["a", "a", "a"], failFirst: true }),
      choice<Act>({ op: "overlap-cold", keys: ["a", "b"], failFirst: false }),
    ];
  },
  act(w, action) {
    if (action.op === "single") {
      if (action.fail) w.state.expectedFailed += 1;
      else w.state.expectedCompleted += 1;
    } else if (action.op === "overlap-warm") {
      w.state.expectedCrossKey += 1;

      if (action.failHolder) {
        w.state.expectedFailed += 1;
        w.state.expectedCompleted += 2;
      } else {
        w.state.expectedCompleted += 3;
      }
    } else if (action.op === "interrupt-entering") {
      // Its write counts as neither completed nor failed.
    } else if (action.op === "interrupt-holder" || action.op === "interrupt-waiter") {
      w.state.expectedCompleted += 1;
    } else if (action.failFirst) {
      w.state.expectedFailed += 1;
      w.state.expectedCompleted += action.keys.length - 1;
    } else {
      w.state.expectedCompleted += action.keys.length;
    }

    w.hosts.locks.send(action);
  },
  reply(_w, sent, raw) {
    // SAFETY: the locks host's act resolves with a Reply.
    const reply = raw as Reply;
    const action = sent.action;
    const expected = expectedReply(action);

    expect(reply.ok, `reply-ok:${action.op}`).toEqual(expected.ok);
    expect(reply.count, `reply-count:${action.op}`).toEqual(expected.count);
  },
  check(w) {
    const snap = w.snapshots.locks;
    const warmOverlaps = snap.overlaps.filter((overlap) => !overlap.cold);

    assert(
      warmOverlaps.length === 0,
      "at-most-one-active-per-warm-key",
      `warm overlap: ${JSON.stringify(warmOverlaps)}`
    );

    const coldOverlaps = snap.overlaps.filter((overlap) => overlap.cold);

    assert(
      coldOverlaps.length === 0,
      "at-most-one-active-per-cold-key",
      `cold overlap: ${JSON.stringify(coldOverlaps)}`
    );

    expect(snap.active, "no-leaked-active-after-quiet").toEqual({});
    expect(snap.heldLocks, "idle-targets-retain-no-lock").toEqual(0);
    expect(snap.completed, "completed-count").toEqual(w.state.expectedCompleted);
    expect(snap.failed, "failed-count").toEqual(w.state.expectedFailed);
    expect(snap.otherRanWhileHeld, "distinct-keys-do-not-block").toEqual(w.state.expectedCrossKey);
  },
});
