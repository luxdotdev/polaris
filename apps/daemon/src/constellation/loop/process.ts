/** Runs a Loop's command (ADR 0122) as worktree setup runs its own: allowlisted env, own group. */
import { Effect } from "effect";
import { executableOf } from "../../platform/executable.ts";
import { killTree, ownProcessGroup, shellCommand } from "../../platform/processes.ts";
import { setupEnv } from "../setup/env.ts";

/** The tail of the output kept to summarise; the rest is drained and dropped. */
export const LOOP_OUTPUT_TAIL = 64 * 1024;

export interface LoopCommandResult {
  /** Null when the command did not start or did not finish in time. */
  readonly exitCode: number | null;
  readonly output: string;
  /** Why there is no exit code. */
  readonly reason: string | null;
}

const tail = async (pipe: ReadableStream<Uint8Array>) => {
  const reader = pipe.getReader();
  const decoder = new TextDecoder();
  let text = "";

  while (true) {
    const next = await reader.read();

    if (next.done) break;
    text = (text + decoder.decode(next.value, { stream: true })).slice(-LOOP_OUTPUT_TAIL);
  }

  return text + decoder.decode();
};

const minutes = (ms: number) => {
  const n = Math.round(ms / 60_000);

  return n >= 1 ? `${n} min` : `${Math.round(ms / 1000)} s`;
};

/** `command` under the Host's shell in `cwd`; its whole tree is killed at `timeoutMs`. */
export const runLoopCommand = (input: {
  readonly command: string;
  readonly cwd: string;
  readonly timeoutMs: number;
}): Effect.Effect<LoopCommandResult> =>
  Effect.promise(async (): Promise<LoopCommandResult> => {
    let child: Bun.Subprocess<"ignore", "pipe", "pipe">;

    try {
      const shell = shellCommand(input.command);

      const [program = "", ...args] = shell.argv;

      child = Bun.spawn([executableOf(program), ...args], {
        cwd: input.cwd,
        env: setupEnv(),
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
        detached: ownProcessGroup(),
        windowsVerbatimArguments: shell.windowsVerbatimArguments,
      });
    } catch (error) {
      return { exitCode: null, output: "", reason: `it could not start: ${String(error)}` };
    }

    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      void killTree(child.pid, "SIGKILL").then(() => child.kill("SIGKILL"));
    }, input.timeoutMs);

    try {
      const [stdout, stderr, code] = await Promise.all([
        tail(child.stdout),
        tail(child.stderr),
        child.exited,
      ]);

      const output = (stdout + stderr).slice(-LOOP_OUTPUT_TAIL);

      return timedOut
        ? { exitCode: null, output, reason: `it timed out after ${minutes(input.timeoutMs)}` }
        : { exitCode: code, output, reason: null };
    } finally {
      clearTimeout(timer);
    }
  });
