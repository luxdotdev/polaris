import { expect, test } from "bun:test";
import { mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { Deferred, Effect, Exit, Fiber, Option } from "effect";
import { newTempDir, removeTempDir } from "../platform/tempDir.testing.ts";
import { pathLocks } from "./pathLocks.ts";

test("one holder per directory under any spelling; other directories stay free, and no lock is left", async () => {
  const dir = newTempDir("path-locks-");
  mkdirSync(join(dir, "a"));
  symlinkSync(join(dir, "a"), join(dir, "link"), "junction");
  const locks = pathLocks();

  try {
    await Effect.runPromise(
      Effect.gen(function* () {
        const entered = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const order: Array<string> = [];

        const holder = yield* Effect.forkChild(
          locks.hold(
            join(dir, "a"),
            Deferred.succeed(entered, undefined).pipe(
              Effect.andThen(Deferred.await(release)),
              Effect.andThen(Effect.sync(() => order.push("holder")))
            )
          )
        );

        yield* Deferred.await(entered);

        const waiter = yield* Effect.forkChild(
          locks.hold(
            join(dir, "link"),
            Effect.sync(() => order.push("waiter"))
          )
        );

        const interrupted = yield* Effect.forkChild(locks.hold(join(dir, "a"), Effect.void));

        expect(yield* locks.tryHold(join(dir, "link"), Effect.succeed(1))).toEqual(Option.none());
        expect(yield* locks.tryHold(join(dir, "b"), Effect.succeed(1))).toEqual(Option.some(1));

        yield* Fiber.interrupt(interrupted);
        yield* Deferred.succeed(release, undefined);
        yield* Fiber.join(waiter);
        yield* Fiber.join(holder);

        expect(order).toEqual(["holder", "waiter"]);
        expect(Exit.isFailure(yield* Effect.exit(locks.hold(dir, Effect.fail("x"))))).toBe(true);
        expect(locks.size()).toBe(0);
      })
    );
  } finally {
    removeTempDir(dir);
  }
});
