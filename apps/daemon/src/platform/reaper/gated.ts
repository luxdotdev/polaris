import { realpathSync, writeSync } from "node:fs";
import * as Option from "effect/Option";
import { childEnv } from "../../service/childEnv.ts";
import { executableOf } from "../executable.ts";
import { DARWIN_OWNER_READY } from "./launchArgs.ts";
import {
  decodeControl,
  INVALID_GENERATOR_CWD,
  type ProcessStart,
  PROCESS_STARTED,
  STOP_PROCESS,
} from "./messages.ts";
import type { Child } from "./tree.ts";

interface Invocation {
  readonly cwd: string;
  readonly program: string;
  readonly args: ReadonlyArray<string>;
}

interface SpawnDirectory {
  cwd?: string;
}

type Cleanup = (child: Child) => () => Promise<void | boolean>;

const verifyCwd = (cwd: string, expected: string) => {
  try {
    process.chdir(cwd);

    if (realpathSync.native(".") === expected) return;
  } catch {}

  throw new Error(INVALID_GENERATOR_CWD);
};

const launch = async (
  { cwd, program, args }: Invocation,
  start: ProcessStart,
  stopped: AbortSignal,
  detached: boolean,
  setup?: Cleanup
): Promise<number> => {
  if (stopped.aborted) return 0;
  const expected = start.expectedCanonicalCwd;
  const directory: SpawnDirectory = {};

  // The generator inherits the directory we checked; do not pass its path back to spawn.
  if (expected === undefined) directory.cwd = cwd;
  else verifyCwd(cwd, expected);

  const child = Bun.spawn([executableOf(program), ...args], {
    ...directory,
    env: childEnv(start.env),
    windowsVerbatimArguments: start.windowsVerbatimArguments ?? false,
    detached,
    stdin: "inherit",
    stdout: "inherit",
    stderr: start.reportLaunch ? "ignore" : "inherit",
  });

  const cleanup = setup?.(child);
  let retirement: Promise<void | boolean> | undefined;
  const retire = () => (retirement ??= cleanup?.() ?? Promise.resolve());

  stopped.addEventListener("abort", retire, { once: true });

  // With launch reporting, the supervisor owns stderr; the CLI cannot forge the marker.
  if (start.reportLaunch) {
    try {
      writeSync(2, PROCESS_STARTED);
    } catch {}
  }

  const code = await child.exited;

  // The Daemon treats a signalled supervisor as unconfirmed, independent of CLI exit codes.
  if ((await retire()) === false) process.kill(process.pid, "SIGKILL");

  return child.signalCode === null ? code : 1;
};

const darwinCleanup = async (): Promise<Cleanup> => {
  const { ownDarwinResponsibility, trackDarwinProcess } = await import("./darwin.ts");
  const owner = ownDarwinResponsibility();

  return (child) => trackDarwinProcess(child, owner).retire;
};

export const runGatedProcess = async (
  invocation: Invocation,
  darwin: boolean,
  startTimeout: number
): Promise<number> => {
  const stopped = new AbortController();
  const start = Promise.withResolvers<ProcessStart | undefined>();
  const linux = process.platform === "linux";

  const onDisconnect = () => {
    start.resolve(undefined);
    stopped.abort();
  };

  const onMessage = (message: Parameters<typeof decodeControl>[0]) => {
    const control = Option.getOrUndefined(decodeControl(message));

    if (control === STOP_PROCESS) onDisconnect();
    else if (control !== undefined) start.resolve(control);
  };

  process.once("disconnect", onDisconnect);

  if (linux || darwin) process.once("SIGTERM", onDisconnect);
  process.on("message", onMessage);
  const deadline = setTimeout(() => start.resolve(undefined), startTimeout);

  if (process.connected === false) onDisconnect();

  try {
    const anchor = darwin ? await darwinCleanup() : undefined;

    if (anchor !== undefined && !stopped.signal.aborted) process.send?.(DARWIN_OWNER_READY);
    const message = await start.promise;
    clearTimeout(deadline);

    if (stopped.signal.aborted) return 0;

    if (message === undefined) throw new Error("Timed out waiting to start the supervised process");
    const setup = linux ? (await import("./subreaper.ts")).becomeSubreaper() : anchor;

    return await launch(invocation, message, stopped.signal, linux || darwin, setup);
  } finally {
    clearTimeout(deadline);
    process.off("disconnect", onDisconnect);
    process.off("SIGTERM", onDisconnect);
    process.off("message", onMessage);
  }
};
