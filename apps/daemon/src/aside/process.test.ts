import { expect, test } from "bun:test";
import { Effect, Exit, Scope } from "effect";
import { tempDir, waitUntil } from "../engine/testing.ts";
import { readLines } from "../lines.ts";
import { isRunning } from "../platform/processes.ts";
import { ownedChild } from "./process.ts";

const sh = (script: string) =>
  ownedChild(["/bin/sh", "-c", script], {
    cwd: tempDir(),
    env: { PATH: process.env.PATH },
    harness: "claude",
    grace: "150 millis",
  });

/** The first line the child prints: each script says it is ready before the test stops it. */
const firstLine = async (stdout: ReadableStream<Uint8Array>) => {
  for await (const line of readLines(stdout)) return line.trim();

  return "";
};

test.skipIf(process.platform === "win32")(
  "a runner that ignores SIGTERM is killed once the grace passes, and the scope waits for it",
  async () => {
    const pid = await Effect.runPromise(
      Effect.gen(function* () {
        const scope = yield* Scope.make();

        const child = yield* Scope.provide(scope)(
          sh('trap "" TERM; echo ready; while :; do sleep 1; done')
        );

        expect(yield* Effect.promise(() => firstLine(child.stdout))).toBe("ready");

        yield* Scope.close(scope, Exit.void);
        // Reaped by the time the scope closed: nothing to poll for.
        expect(child.exitCode ?? child.signalCode).not.toBeNull();
        expect(child.signalCode).toBe("SIGKILL");

        return child.pid;
      })
    );

    expect(isRunning(pid)).toBe(false);
  },
  60_000
);

test.skipIf(process.platform === "win32")(
  "a descendant the runner left behind, ignoring SIGTERM, ends with its process group",
  async () => {
    const descendant = await Effect.runPromise(
      Effect.gen(function* () {
        const scope = yield* Scope.make();

        // The descendant prints its own pid strictly after installing `trap "" TERM`.
        const child = yield* Scope.provide(scope)(
          sh("/bin/sh -c 'trap \"\" TERM; echo $$; exec sleep 60' & wait")
        );

        const pid = Number(yield* Effect.promise(() => firstLine(child.stdout)));

        expect(Number.isInteger(pid) && pid > 0).toBe(true);
        expect(isRunning(pid)).toBe(true);
        yield* Scope.close(scope, Exit.void);

        return pid;
      })
    );

    // Killed with its group before the scope closed; the system reaps the zombie a moment later.
    await Effect.runPromise(
      waitUntil(
        () => !isRunning(descendant),
        10_000,
        `descendant process pid ${descendant} still running after group SIGKILL`
      )
    );
    expect(isRunning(descendant)).toBe(false);
  },
  60_000
);
