import { describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { EffectStepScheduler, SchedulerStalled } from "./effectScheduler.testing.ts";

const ROUND_OF_TWO = { replay: [], calls: 2 };

/** Two fibers that each yield between steps, so every quantum is a choice point between them. */
const twoYielders = (trace: Array<string>) =>
  Effect.forEach(
    ["a", "b"],
    (name) =>
      Effect.forEach([1, 2, 3], (i) =>
        Effect.sync(() => trace.push(`${name}${i}`)).pipe(Effect.andThen(Effect.yieldNow))
      ),
    { concurrency: "unbounded", discard: true }
  );

describe("EffectStepScheduler.run", () => {
  test("a read-only hook after a concurrent round runs its effect alone", async () => {
    const sched = new EffectStepScheduler();
    sched.begin(ROUND_OF_TWO);
    sched.beginObserve();

    expect(await sched.run(Effect.succeed("observed"))).toBe("observed");
  });

  test("runNow after a concurrent round runs its effect alone (open, close)", async () => {
    const sched = new EffectStepScheduler();
    sched.begin(ROUND_OF_TWO);

    expect(await sched.runNow(Effect.succeed("closed"))).toBe("closed");
  });

  test("a round's batch starts once its last call arrives and resolves every call", async () => {
    const sched = new EffectStepScheduler();
    sched.begin(ROUND_OF_TWO);
    const first = sched.run(Effect.succeed(1));
    const second = sched.run(Effect.succeed(2));

    expect(await Promise.all([first, second])).toEqual([1, 2]);
  });

  test("a stall rejects every call of the batch, not only the last", async () => {
    const sched = new EffectStepScheduler();
    sched.begin(ROUND_OF_TWO);
    const first = sched.run(Effect.never);
    const second = sched.run(Effect.never);
    const outcomes = await Promise.allSettled([first, second]);

    for (const outcome of outcomes) {
      expect(outcome.status).toBe("rejected");
      expect(outcome.status === "rejected" && outcome.reason).toBeInstanceOf(SchedulerStalled);
    }
  });

  test("an effect's failure rejects its own call", async () => {
    const sched = new EffectStepScheduler();

    const [outcome] = await Promise.allSettled([sched.runNow(Effect.fail(new Error("boom")))]);

    expect(outcome.status === "rejected" && outcome.reason).toEqual(new Error("boom"));
  });

  test("a read-only hook takes no decision from the step's schedule", async () => {
    const sched = new EffectStepScheduler();
    sched.begin({ strategy: "random", seed: 7n });
    sched.beginObserve();
    await sched.run(twoYielders([]));
    sched.endObserve();

    expect(sched.log().decisions).toEqual([]);

    await sched.run(twoYielders([]));

    expect(sched.log().decisions.length).toBeGreaterThan(0);
  });
});

describe("EffectStepScheduler.settle", () => {
  test("reports io, not settled, when declared outside work never arrives", async () => {
    const sched = new EffectStepScheduler({ ioDeadlineMs: 20 });
    const out = await sched.settle(() => false);

    expect(out).toMatchObject({ settled: false, reason: "io" });
  });

  test("settleOrThrow fails on declared I/O that never arrives instead of reporting idle", async () => {
    const sched = new EffectStepScheduler({ ioDeadlineMs: 20 });

    await Promise.resolve(
      expect(sched.settleOrThrow(() => false)).rejects.toThrow(/settle reported io: waitFor/)
    );
  });

  test("reports quanta, not settled, when fibers never go quiet", async () => {
    const sched = new EffectStepScheduler({ maxQuanta: 200 });
    sched.fork(Effect.forever(Effect.yieldNow));
    const out = await sched.settle();
    sched.teardown();

    expect(out).toMatchObject({ settled: false, reason: "quanta" });
  });

  test("reports the earliest pending virtual timer, so idle-with-timers isn't truly idle", async () => {
    const sched = new EffectStepScheduler();
    // oxlint-disable-next-line polaris/no-fixed-sleep -- on the scheduler's virtual clock: no real time passes
    const later = sched.fork(Effect.sleep("45 millis"));
    // oxlint-disable-next-line polaris/no-fixed-sleep -- on the scheduler's virtual clock: no real time passes
    sched.fork(Effect.sleep("20 millis"));
    // oxlint-disable-next-line polaris/no-fixed-sleep -- on the scheduler's virtual clock: no real time passes
    sched.fork(Effect.sleep("35 millis"));

    expect(await sched.settle()).toMatchObject({ settled: true, nextTimerNs: 20_000_000n });

    sched.advanceMs(20);

    expect((await sched.settle()).nextTimerNs).toBe(35_000_000n);

    later.interruptUnsafe();
    sched.advanceMs(15);

    expect((await sched.settle()).nextTimerNs).toBeNull();
  });

  test("waits for declared outside work however long the machine takes", async () => {
    const sched = new EffectStepScheduler();
    let arrived = false;
    // The copied schedulers gave up after about 40 ms of real time: a loaded host overran that.
    setTimeout(() => (arrived = true), 150);
    const out = await sched.settle(() => arrived);

    expect(out).toMatchObject({ settled: true, reason: "idle" });
    expect(arrived).toBe(true);
  });

  test("runs a fiber the declared I/O resumed as it finished before reporting idle", async () => {
    const sched = new EffectStepScheduler();
    let resume: (() => void) | undefined;
    let ran = false;
    let pumped = false;
    sched.fork(
      Effect.sync(() => (pumped = true)).pipe(
        Effect.andThen(
          Effect.callback<void>((r) => {
            resume = () => r(Effect.void);
          })
        ),
        Effect.andThen(Effect.yieldNow),
        Effect.andThen(Effect.sync(() => (ran = true)))
      )
    );
    let arrived = false;

    // The I/O completes after the last pump, as settle reads waitFor, resuming its fiber.
    const out = await sched.settle(() => {
      if (pumped && !arrived && resume !== undefined) {
        arrived = true;
        resume();
      }

      return arrived;
    });

    const ranBeforeReturn = ran;
    sched.teardown();

    expect(out).toMatchObject({ settled: true, reason: "idle" });
    expect(ranBeforeReturn).toBe(true);
  });

  test("waits for declared I/O a fiber starts during the pump instead of reporting idle", async () => {
    const sched = new EffectStepScheduler();
    let ioPending = false;
    let ran = false;
    sched.fork(
      Effect.callback<void>((resume) => {
        ioPending = true;
        setTimeout(() => {
          ioPending = false;
          resume(Effect.void);
        }, 30);
      }).pipe(Effect.andThen(Effect.sync(() => (ran = true))))
    );

    const out = await sched.settle(() => !ioPending);
    const atReturn = { ioPending, ran };
    sched.teardown();

    expect(out).toMatchObject({ settled: true, reason: "idle" });
    expect(atReturn).toEqual({ ioPending: false, ran: true });
  });

  test("one settle shares its quanta budget across the pumps of a long I/O wait", async () => {
    const sched = new EffectStepScheduler({ maxQuanta: 100 });
    let pending: (() => void) | undefined;

    const busyOnEachWake = (): Effect.Effect<void> =>
      Effect.callback<void>((r) => {
        pending = () => r(Effect.void);
      }).pipe(
        Effect.andThen(Effect.forEach(Array.from({ length: 20 }), () => Effect.yieldNow)),
        Effect.andThen(Effect.suspend(busyOnEachWake))
      );

    sched.fork(busyOnEachWake());

    let wakes = 0;

    // Each wake yields 20 times: 10 wakes need 200 quanta, so a shared 100-quanta budget stops early.
    const out = await sched.settle(() => {
      if (wakes >= 10) return true;

      if (pending !== undefined) {
        const resume = pending;
        pending = undefined;
        wakes++;
        resume();
      }

      return false;
    });

    sched.teardown();

    expect(out).toMatchObject({ settled: false, reason: "quanta" });
  });
});

describe("EffectStepScheduler clock", () => {
  test("advanceMs wakes due sleeps on the virtual clock only", async () => {
    const sched = new EffectStepScheduler({ epochMs: 1_000 });
    const woke: Array<number> = [];
    sched.fork(
      // oxlint-disable-next-line polaris/no-fixed-sleep -- on the scheduler's virtual clock: no real time passes
      Effect.sleep("50 millis").pipe(Effect.andThen(Effect.sync(() => woke.push(sched.nowMs()))))
    );
    sched.pump();
    sched.advanceMs(49);
    sched.pump();

    expect(woke).toEqual([]);

    sched.advanceMs(1);
    sched.pump();

    expect(woke).toEqual([1_050]);
  });
});

describe("EffectStepScheduler.pump", () => {
  test("throws when fibers are still runnable after its quanta budget", () => {
    const sched = new EffectStepScheduler();
    sched.fork(Effect.forever(Effect.yieldNow));

    expect(() => sched.pump(100)).toThrow(SchedulerStalled);
    sched.teardown();
  });

  test("pumpWithSleeps throws when a woken fiber never goes quiet", () => {
    const sched = new EffectStepScheduler();
    // oxlint-disable-next-line polaris/no-fixed-sleep -- on the scheduler's virtual clock: no real time passes
    sched.fork(Effect.sleep("10 millis").pipe(Effect.andThen(Effect.forever(Effect.yieldNow))));

    expect(() => sched.pumpWithSleeps(4, 100)).toThrow(SchedulerStalled);
    sched.teardown();
  });

  test("pumpWithSleeps returns the timer still pending after its sleep budget", () => {
    const sched = new EffectStepScheduler();
    // oxlint-disable-next-line polaris/no-fixed-sleep -- on the scheduler's virtual clock: no real time passes
    sched.fork(Effect.forever(Effect.sleep("10 millis")));

    expect(sched.pumpWithSleeps(2)).toBe(30_000_000n);
    sched.teardown();
  });
});
