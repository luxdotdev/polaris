import type { Options } from "@anthropic-ai/claude-agent-sdk";
import { spawn } from "node:child_process";
import type { SessionId } from "@polaris/protocol";
import { harnessProcesses } from "../processIdentity.ts";
import { guardExit } from "../../resources/lostExit.ts";
import { Deferred, Effect, Schema } from "effect";
import { harnessEnv } from "../environment.ts";
import { executableOf } from "../../platform/executable.ts";

const hasPid = Schema.is(Schema.Struct({ pid: Schema.Int }));

/** Wrap this query's actual spawn, including shim overrides, before it can run tools. */
export const trackClaudeProcess = (options: Options, sessionId: SessionId) => {
  let running = 0;
  let drained: Deferred.Deferred<void> | undefined;

  const awaitExit = Effect.gen(function* () {
    while (running > 0 && drained !== undefined) yield* Deferred.await(drained);
  });

  const start: NonNullable<Options["spawnClaudeCodeProcess"]> =
    options.spawnClaudeCodeProcess ??
    (({ command, args, cwd, env, signal }) => {
      const child = spawn(executableOf(command), args, {
        cwd,
        env: harnessEnv(env),
        signal,
        stdio: "pipe",
        windowsHide: true,
      });

      child.stderr.on("data", (chunk: Buffer) => options.stderr?.(chunk.toString()));
      child.stderr.resume();

      return guardExit(child);
    });

  options.spawnClaudeCodeProcess = (input) => {
    const child = start(input);

    if (running++ === 0) drained = Deferred.makeUnsafe<void>();

    const confirmExit = () => {
      if (--running === 0 && drained !== undefined) Deferred.doneUnsafe(drained, Effect.void);
    };

    child.once("exit", confirmExit);

    if (process.platform === "win32" || !hasPid(child)) return child;
    let unregister: () => void;

    try {
      unregister = harnessProcesses.register(child.pid, { kind: "agentSession", sessionId });
    } catch (error) {
      child.kill("SIGKILL");
      throw error;
    }

    child.once("exit", unregister);
    child.once("error", unregister);

    return child;
  };

  return () => (drained === undefined ? undefined : awaitExit);
};

/** Closing an SDK query initiates cleanup; only the tracked processes can confirm it. */
export const queryClosure = (
  ownerExit: () => Effect.Effect<void> | undefined,
  closeQuery: () => void
) => {
  let closingExit: Effect.Effect<void> | undefined;

  const closeIfExclusive = Effect.fnUntraced(function* (begin: Effect.Effect<boolean>) {
    const exit = ownerExit();

    if (exit === undefined || !(yield* begin)) return false;
    closingExit = exit;
    closeQuery();

    return yield* exit.pipe(Effect.interruptible, Effect.timeout("5 seconds"), Effect.isSuccess);
  });

  return {
    closeIfExclusive,
    waitForClosingOwner: Effect.suspend(() => closingExit ?? Effect.void),
  };
};
