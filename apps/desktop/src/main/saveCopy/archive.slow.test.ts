import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Deferred, Effect, Exit, Fiber, Option, Schedule } from "effect";
import {
  awaitReady,
  cleanup,
  connect,
  launchDaemon,
} from "../../../../../packages/bench/src/daemon.ts";
import { input } from "./saveCopy.testing.ts";
import { copy, sourceOf } from "./source.ts";

// The bench launcher uses a Unix socket, not the Windows named pipe.
for (const stop of ["cancel", "write failure"]) {
  test.skipIf(process.platform === "win32")(
    `${stop} with a full archive queue leaves the same Host bridge usable`,
    async () => {
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const daemon = yield* Effect.acquireRelease(
              Effect.promise(() => launchDaemon({ binary: null })),
              (value) =>
                Effect.promise(async () => {
                  await value.stop();
                  cleanup(value.home);
                })
            );

            const path = join(daemon.home, "folder");
            const file = join(path, "large");
            const size = 4 * 1024 * 1024;
            mkdirSync(path);
            writeFileSync(file, Buffer.alloc(size));
            yield* awaitReady(daemon, 30_000);
            const { connection } = yield* connect(daemon, "bridge");
            const source = sourceOf(connection);
            const writing = yield* Deferred.make<void>();
            const release = yield* Deferred.make<never, "write-failed">();

            const transfer = yield* copy(source, { ...input, kind: "folder", path }, () =>
              Deferred.succeed(writing, undefined).pipe(Effect.andThen(Deferred.await(release)))
            ).pipe(Effect.forkScoped);

            yield* Deferred.await(writing).pipe(Effect.timeout(30_000));
            // Keep the first write paused until the blocked wire reader stops processing pongs.
            yield* connection.roundTrip.pipe(
              Effect.timeoutOption(1000),
              Effect.repeat({ until: Option.isNone, schedule: Schedule.spaced(10) }),
              Effect.timeout(30_000)
            );

            if (stop === "cancel") {
              yield* Fiber.interrupt(transfer);
              expect(Exit.hasInterrupts(yield* Fiber.await(transfer))).toBe(true);
            } else {
              yield* Deferred.fail(release, "write-failed");
              expect(yield* Effect.flip(Fiber.join(transfer))).toBe("write-failed");
            }

            const stat = yield* source.stat({ path: file }).pipe(Effect.timeout(30_000));
            expect(stat.size).toBe(size);
          })
        )
      );
    },
    120_000
  );
}
