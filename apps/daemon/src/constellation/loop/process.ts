/**
 * Runs a Loop's command (ADR 0122) as worktree setup runs its own: allowlisted env, own group.
 * A check's processes never outlive it: at its end, its deadline or a restart its tree is killed.
 */
import { readFileSync } from "node:fs";
import type { LoopCheckProcess, LoopCheckSettlement } from "@polaris/protocol";
import { liveProcessTable } from "../../platform/processTable.ts";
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

export interface LoopCommandRun extends LoopCheckProcess {
  /**
   * Lets the command run. Until then the process waits and has run nothing, and it ends
   * without running anything if this Daemon dies first. Call it once the process is recorded.
   * It rejects when the process is already over or could not be told to run: stop it then.
   */
  readonly release: () => Promise<void>;
  readonly result: Promise<LoopCommandResult>;
  /** Ends the run now, as its deadline would. */
  readonly stop: () => Promise<void>;
}

/** `gone`: no such process, or another user's. `unreadable`: it is there and can't be told apart. */
export type ProcessState =
  | { readonly kind: "alive"; readonly started: string }
  | { readonly kind: "gone" }
  | { readonly kind: "unreadable" };

/** How a Loop's runs read the Host's processes; tests pass a fake. */
export interface LoopProcessHost {
  readonly state: (pid: number) => ProcessState;
  /** This boot's identity, or null when it can't be read. */
  readonly boot: () => string | null;
  /** Adds to `tracked` what descends from it now. It reads every process: it can take seconds. */
  readonly scan: (tracked: Map<number, string | null>) => Promise<void>;
  /** SIGKILL to one process. */
  readonly kill: (pid: number) => void;
  /** SIGKILL to `root`'s process group; its tree on Windows. */
  readonly killGroup: (root: number) => Promise<void>;
}

const startOf = (pid: number): string | null => {
  if (process.platform !== "win32") return liveProcessTable.identity(pid).started;
  const created = processCreated(pid);

  return created === null ? null : `filetime ${created}`;
};

const stateOf = (pid: number): ProcessState => {
  try {
    const started = startOf(pid);

    if (started !== null && started !== "") return { kind: "alive", started };
  } catch {
    // No start time: the probe below says whether the process is gone or only unreadable.
  }

  try {
    process.kill(pid, 0);

    return { kind: "unreadable" };
  } catch (error) {
    // SAFETY: Node and Bun throw a system error carrying `code` from `process.kill`.
    const code = (error as NodeJS.ErrnoException).code;

    // EPERM: the pid is another user's process now, never one this Daemon started.
    return code === "ESRCH" || code === "EPERM" ? { kind: "gone" } : { kind: "unreadable" };
  }
};

let knownBoot: string | null | undefined;

/** Linux's boot id and macOS's boot session; Windows has none read here, where start times are absolute. */
const readBoot = (): string | null => {
  try {
    if (process.platform === "linux")
      return readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim() || null;

    if (process.platform !== "darwin") return process.platform;

    const sysctl = Bun.spawnSync([executableOf("sysctl"), "-n", "kern.bootsessionuuid"], {
      env: childEnv(),
      stdin: "ignore",
      stderr: "ignore",
      timeout: 5000,
    });

    return sysctl.success ? sysctl.stdout.toString().trim() || null : null;
  } catch {
    return null;
  }
};

/** A process's start time, or null when no such process runs (or it can't be read). */
export const startedOf = (pid: number): string | null => {
  const state = stateOf(pid);

  return state.kind === "alive" ? state.started : null;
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

const killOne = (pid: number) => {
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // Already gone.
  }
};

export const liveLoopProcessHost: LoopProcessHost = {
  state: stateOf,
  boot: () => (knownBoot ??= readBoot()),
  scan: track,
  kill: killOne,
  killGroup: (root) => killTree(root, "SIGKILL"),
};

/** Ends everything `root` started: its group, and what was seen leaving it (setsid, setpgid). */
const endTree = async (
  root: number,
  tracked: Map<number, string | null>,
  host: LoopProcessHost
) => {
  await host.scan(tracked);
  await host.killGroup(root);

  for (const [pid, started] of tracked) {
    if (pid === root || started === null) continue;
    const now = host.state(pid);

    if (now.kind === "alive" && now.started === started) host.kill(pid);
  }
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

const schedule = (fire: () => void, ms: number) => {
  const timer = setTimeout(fire, ms);

  return () => clearTimeout(timer);
};

type LoopChild = Pick<
  Bun.Subprocess<"pipe", "pipe", "pipe">,
  "pid" | "exited" | "stdout" | "stderr"
> & {
  readonly stdin: Pick<Bun.FileSink, "write" | "end">;
};

interface LoopCommandBoundaries {
  readonly spawn?: (
    argv: string[],
    options: Bun.SpawnOptions.OptionsObject<"pipe", "pipe", "pipe">
  ) => LoopChild;
  readonly host?: LoopProcessHost;
  readonly drain?: (ms: number) => Promise<void>;
  readonly deadline?: typeof schedule;
  readonly environment?: Readonly<Record<string, string | undefined>>;
}

/** Runs its arguments as a command once a line arrives on stdin; on end of input it runs nothing. */
const GATE = 'IFS= read -r _ || exit 125; exec "$@" </dev/null';

/**
 * Spawns `command` under the Host's shell in `cwd`, held: it runs only after `release`. From
 * then the result is in by `timeoutMs` whatever its descendants do: reading stops at the
 * deadline and the whole tree is killed. Windows has no hold: the command starts at once.
 */
export const startLoopCommand = (
  input: {
    readonly command: string;
    readonly cwd: string;
    readonly timeoutMs: number;
  },
  boundaries: LoopCommandBoundaries = {}
): LoopCommandRun | { readonly failed: string } => {
  const {
    host = liveLoopProcessHost,
    spawn = Bun.spawn,
    drain = wait,
    deadline = schedule,
  } = boundaries;

  const held = process.platform !== "win32";
  let child: LoopChild;

  try {
    const shell = shellCommand(input.command);
    const argv = held ? ["/bin/sh", "-c", GATE, "polaris-loop", ...shell.argv] : shell.argv;
    const [program = "", ...args] = argv;

    child = spawn([executableOf(program), ...args], {
      cwd: input.cwd,
      env: setupEnv(boundaries.environment),
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      detached: ownProcessGroup(),
      windowsVerbatimArguments: shell.windowsVerbatimArguments,
    });
  } catch (error) {
    return { failed: `it could not start: ${String(error)}` };
  }

  // Nothing holds the command there: it reads no input from the start.
  if (!held) void child.stdin.end();
  const gate = child.stdin;
  const root = child.pid;
  const state = host.state(root);
  const started = state.kind === "alive" ? state.started : null;
  const boot = host.boot();
  const tracked = new Map<number, string | null>([[root, started]]);
  const pipes = [tail(child.stdout), tail(child.stderr)];
  let ended: "exited" | "deadline" | "stopped" | undefined;
  let cancelDeadline: (() => void) | undefined;
  let finish: () => void = () => {};

  const over = new Promise<void>((resolve) => {
    finish = resolve;
  });

  const end = (how: "exited" | "deadline" | "stopped") => {
    if (ended !== undefined) return;
    ended = how;
    finish();
  };

  const sampler = setInterval(() => void host.scan(tracked), SAMPLE_MS);

  void child.exited.then(() => end("exited"));

  const result = (async (): Promise<LoopCommandResult> => {
    await over;
    clearInterval(sampler);
    cancelDeadline?.();

    // An exited command's output is in the pipe already; anything later is a descendant's.
    if (ended === "exited")
      await Promise.race([Promise.all(pipes.map((pipe) => pipe.done)), drain(DRAIN_MS)]);
    await endTree(root, tracked, host);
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

  const stop = async () => {
    end("stopped");
    await result;
  };

  // Without an identity a restart could not tell this process from another: it never runs.
  if (started === null || boot === null) {
    void stop();

    return { failed: "it could not start: this host's processes could not be read" };
  }

  return {
    pid: root,
    pgid: root,
    started,
    boot,
    release: async () => {
      if (cancelDeadline !== undefined) return;

      if (ended !== undefined) throw new Error("its process ended before it was let run");
      cancelDeadline = deadline(() => end("deadline"), input.timeoutMs);

      if (!held) return;
      await gate.write("\n");
      await gate.end();
    },
    result,
    stop,
  };
};

/** Whether `run`'s recorded root is still that process now: alive, same boot, same start time. */
const standing = (run: LoopCheckProcess, host: LoopProcessHost) => {
  const boot = host.boot();

  if (boot === null) return "unreadable" as const;

  if (boot !== run.boot) return "orphaned" as const;
  const now = host.state(run.pid);

  if (now.kind === "unreadable") return "unreadable" as const;

  return now.kind === "alive" && now.started === run.started
    ? ("own" as const)
    : ("orphaned" as const);
};

/**
 * Ends a run an earlier Daemon left, if it still lives. Its tree is killed only while its root
 * is the recorded process: the same pid, start time and boot, read again after the scan and
 * right before each signal. The root goes last; once it is gone, changed or unreadable no more
 * is signalled, and its group, which may be anyone's by now, is left alone.
 */
export const settleLoopRun = async (
  run: LoopCheckProcess | null,
  host: LoopProcessHost = liveLoopProcessHost
): Promise<LoopCheckSettlement | "unreadable"> => {
  if (run === null) return "unspawned";
  const before = standing(run, host);

  if (before !== "own") return before;
  const tracked = new Map<number, string | null>([[run.pid, run.started]]);

  // The root can exit while every process is read, and its pid or group be someone else's.
  await host.scan(tracked);

  for (const [pid, started] of tracked) {
    if (pid === run.pid || started === null) continue;
    const root = standing(run, host);

    if (root !== "own") return root;
    const now = host.state(pid);

    if (now.kind === "alive" && now.started === started) host.kill(pid);
  }

  const last = standing(run, host);

  if (last !== "own") return last;
  await host.killGroup(run.pid);

  return "ended";
};
