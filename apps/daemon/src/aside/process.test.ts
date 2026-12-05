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
  }
);

test.skipIf(process.platform === "win32")(
  "a descendant the runner left behind, ignoring SIGTERM, ends with its process group",
  async () => {
    const descendant = await Effect.runPromise(
      Effect.gen(function* () {
        const scope = yield* Scope.make();
        // The leader dies on SIGTERM; its background child ignores it and would live on.
        const child = yield* Scope.provide(scope)(sh('(trap "" TERM; sleep 60) & echo $!; wait'));
        const pid = Number(yield* Effect.promise(() => firstLine(child.stdout)));

        expect(isRunning(pid)).toBe(true);
        yield* Scope.close(scope, Exit.void);

        return pid;
      })
    );

    // Killed with its group before the scope closed; the system reaps the zombie a moment later.
    await Effect.runPromise(waitUntil(() => !isRunning(descendant)));
    expect(isRunning(descendant)).toBe(false);
  }
);
