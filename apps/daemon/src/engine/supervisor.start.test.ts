import { describe, expect, test } from "bun:test";
import { Clock, Duration, Effect, Fiber, Latch, Logger } from "effect";
import { HarnessError } from "../harness/HarnessDriver.ts";
import { timedStart } from "./supervisor.start.ts";

const logged = async <A, E>(effect: Effect.Effect<A, E>) => {
  const logs: Array<string> = [];
  const logger = Logger.make((entry) => void logs.push(Logger.formatSimple.log(entry)));

  const exit = await Effect.runPromise(
    Effect.exit(effect.pipe(Effect.provide(Logger.layer([logger]))))
  );

  return { logs, exit };
};

describe("timedStart", () => {
  test("logs the open and how long it took, at info, for the session", async () => {
    const { logs } = await logged(timedStart(Effect.succeed(1), "claude", "1 second", "pi", "s-1"));

    expect(logs).toHaveLength(2);
    expect(logs[0]).toContain("session s-1: opening Claude Code");
    expect(logs[1]).toMatch(/session s-1: Claude Code opened in \d+ ms/);
    expect(logs.every((line) => line.includes("level=INFO"))).toBe(true);
  });

  test("a start that never reports back logs why it failed", async () => {
    const { logs, exit } = await logged(
      Effect.gen(function* () {
        const live = yield* Clock.Clock;
        const timer = Latch.makeUnsafe(false);
        const advance = Latch.makeUnsafe(false);

        const clock: Clock.Clock = {
          currentTimeMillisUnsafe: () => live.currentTimeMillisUnsafe(),
          currentTimeMillis: live.currentTimeMillis,
          currentTimeNanosUnsafe: () => live.currentTimeNanosUnsafe(),
          currentTimeNanos: live.currentTimeNanos,
          monotonicTimeNanosUnsafe: () => live.monotonicTimeNanosUnsafe(),
          monotonicTimeNanos: live.monotonicTimeNanos,
          sleep: (delay) =>
            Effect.sync(() => {
              expect(Duration.toMillis(delay)).toBe(20);
              timer.openUnsafe();
            }).pipe(Effect.andThen(advance.await)),
        };

        const startup = yield* timedStart(Effect.never, "codex", "20 millis", "pi", "s-2").pipe(
          Effect.provideService(Clock.Clock, clock),
          Effect.flip,
          Effect.forkChild
        );

        yield* timer.await;
        yield* advance.open;
        const error = yield* Fiber.join(startup);
        expect(error).toBeInstanceOf(HarnessError);
        expect(error.message).toContain("Codex didn't start on pi");
      }).pipe(Effect.timeout("10 seconds"))
    );

    expect(exit._tag).toBe("Success");
    expect(logs.at(-1)).toContain("session s-2: Codex failed to open: Codex didn't start on pi");
  }, 15_000);

  test("a crash in the open logs its message", async () => {
    const { logs } = await logged(
      timedStart(Effect.die(new Error("boom")), "claude", "1 second", "pi", "s-3")
    );

    expect(logs.at(-1)).toContain(
      "Claude Code failed to open: Claude Code couldn't start on pi: boom"
    );
  });
});
