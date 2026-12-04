/**
 * Runs a Loop's command (ADR 0122) as worktree setup runs its own: allowlisted env, own group.
 * A check's processes never outlive it: at its end, its deadline or a restart its tree is killed.
 */
import { liveProcessTable } from "../../harness/processTable.ts";
import { executableOf } from "../../platform/executable.ts";
import { killTree, ownProcessGroup, shellCommand } from "../../platform/processes.ts";
import { processCreated } from "../../platform/windowsNative.ts";
import { childEnv } from "../../service/childEnv.ts";
import { setupEnv } from "../setup/env.ts";

/** The tail of the output kept to summarise; the rest is drained and dropped. */
export const LOOP_OUTPUT_TAIL = 64 * 1024;

/** How long an exited command's pipes may still drain: a descendant can hold them open. */
const DRAIN_MS = 250;

/** How often a running check's process tree is read, to know what left its group. */
const SAMPLE_MS = 1000;

export interface LoopCommandResult {
  /** Null when the command did not start or did not finish in time. */
  readonly exitCode: number | null;
  readonly output: string;
  /** Why there is no exit code. */
  readonly reason: string | null;
}

/** A process as a restart can find it again: `started` tells a reused pid apart. */
export interface LoopProcess {
  readonly pid: number;
  readonly pgid: number;
  readonly started: string;
}

export interface LoopCommandRun extends LoopProcess {
  readonly result: Promise<LoopCommandResult>;
  /** Ends the run now, as its deadline would. */
  readonly stop: () => Promise<void>;
}

/** A process's start time, or null when no such process runs (or it can't be read). */
export const startedOf = (pid: number): string | null => {
  try {
    if (process.platform === "win32") {
      const created = processCreated(pid);

      return created === null ? null : `filetime ${created}`;
    }

    return liveProcessTable.identity(pid).started;
  } catch {
    return null;
  }
};

/** Every process's parent, from one `ps`; empty when `ps` is missing, fails or stalls. */
const parents = async (): Promise<ReadonlyMap<number, number>> => {
  const table = new Map<number, number>();

  if (process.platform === "win32") return table;

  try {
    const ps = Bun.spawn([executableOf("ps"), "-A", "-o", "pid=,ppid="], {
      env: childEnv(),
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
      timeout: 5000,
    });

    for (const line of (await new Response(ps.stdout).text()).split("\n")) {
      const [pid, parent] = line.trim().split(/\s+/).map(Number);

      if (pid !== undefined && parent !== undefined && pid > 1) table.set(pid, parent);
    }
  } catch {
    // No table: only the process group is known.
  }

  return table;
};

/** Adds to `tracked` every process whose ancestry reaches a tracked pid, with its start time. */
const track = async (tracked: Map<number, string | null>) => {
  const table = await parents();
  let grew = true;

  while (grew) {
    grew = false;

    for (const [pid, parent] of table)
      if (!tracked.has(pid) && tracked.has(parent)) {
        tracked.set(pid, startedOf(pid));
        grew = true;
      }
  }
};

/** SIGKILL to each tracked process that is still the one seen: a reused pid is left alone. */
const killTracked = (tracked: ReadonlyMap<number, string | null>, root: number) => {
  for (const [pid, started] of tracked) {
    if (pid === root || started === null || startedOf(pid) !== started) continue;

    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Already gone.
    }
  }
};

/** Ends everything `root` started: its group, and what was seen leaving it (setsid, setpgid). */
const endTree = async (root: number, tracked: Map<number, string | null>) => {
  await track(tracked);
  await killTree(root, "SIGKILL");
  killTracked(tracked, root);
};

/** A pipe's tail; `stop` ends the read at once, whoever still holds the pipe open. */
const tail = (pipe: ReadableStream<Uint8Array>) => {
  const reader = pipe.getReader();
  const decoder = new TextDecoder();
  let text = "";

  const done = (async () => {
    try {
      while (true) {
        const next = await reader.read();

        if (next.done) break;
        text = (text + decoder.decode(next.value, { stream: true })).slice(-LOOP_OUTPUT_TAIL);
      }
    } catch {
      // Cancelled at the deadline.
    }
  })();

  return { done, text: () => text, stop: () => reader.cancel().catch(() => {}) };
};

const minutes = (ms: number) => {
  const n = Math.round(ms / 60_000);

  return n >= 1 ? `${n} min` : `${Math.round(ms / 1000)} s`;
};

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Starts `command` under the Host's shell in `cwd`. The result is in by `timeoutMs` whatever the
 * command's descendants do: reading stops at the deadline and the whole tree is killed.
 */
export const startLoopCommand = (input: {
  readonly command: string;
  readonly cwd: string;
  readonly timeoutMs: number;
}): LoopCommandRun | { readonly failed: string } => {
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
    return { failed: `it could not start: ${String(error)}` };
  }

  const root = child.pid;
  const tracked = new Map<number, string | null>([[root, startedOf(root)]]);
  const pipes = [tail(child.stdout), tail(child.stderr)];
  let ended: "exited" | "deadline" | "stopped" | undefined;
  let finish: () => void = () => {};

  const over = new Promise<void>((resolve) => {
    finish = resolve;
  });

  const end = (how: "exited" | "deadline" | "stopped") => {
    if (ended !== undefined) return;
    ended = how;
    finish();
  };

  const sampler = setInterval(() => void track(tracked), SAMPLE_MS);
  const deadline = setTimeout(() => end("deadline"), input.timeoutMs);

  void child.exited.then(() => end("exited"));

  const result = (async (): Promise<LoopCommandResult> => {
    await over;
    clearInterval(sampler);
    clearTimeout(deadline);

    // An exited command's output is in the pipe already; anything later is a descendant's.
    if (ended === "exited")
      await Promise.race([Promise.all(pipes.map((pipe) => pipe.done)), wait(DRAIN_MS)]);
    await endTree(root, tracked);
    await Promise.all(pipes.map((pipe) => pipe.stop()));

    const output = pipes
      .map((pipe) => pipe.text())
      .join("")
      .slice(-LOOP_OUTPUT_TAIL);

    if (ended === "deadline")
      return { exitCode: null, output, reason: `it timed out after ${minutes(input.timeoutMs)}` };

    if (ended === "stopped") return { exitCode: null, output, reason: "it was stopped" };

    return { exitCode: await child.exited, output, reason: null };
  })();

  return {
    pid: root,
    pgid: root,
    started: tracked.get(root) ?? "",
    result,
    stop: async () => {
      end("stopped");
      await result;
    },
  };
};

/**
 * Ends a run an earlier Daemon started, if it still lives. A root that is still the recorded
 * process is killed with its tree; a gone root leaves at most its orphaned group, which is killed.
 */
export const settleLoopRun = async (run: LoopProcess): Promise<void> => {
  const now = startedOf(run.pid);

  if (now !== null && run.started !== "" && now === run.started) {
    await endTree(run.pid, new Map([[run.pid, now]]));

    return;
  }

  // Another process has the pid: the recorded group is gone, and this one is not ours to signal.
  if (now !== null || process.platform === "win32") return;

  try {
    process.kill(-run.pgid, "SIGKILL");
  } catch {
    // No such group: the run ended with its Daemon.
  }
};
