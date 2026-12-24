import { childEnv, repositoryEnv } from "../../service/childEnv.ts";
import { dirname } from "node:path";
import { executableOf } from "../executable.ts";
import { containProcessUntilEmpty } from "../windowsNative.ts";
import { posixSupervisorRetirement } from "./posixSupervisorRetirement.ts";
import { DARWIN_BOOTSTRAP, DARWIN_OWNER_READY, supervisorArgs } from "./launchArgs.ts";
import { OWNER_VARIABLE, startMessage, STOP_PROCESS } from "./messages.ts";
import { running } from "./tree.ts";

type Stdio = "pipe" | "ignore";

interface OwnedOptions<In extends Stdio, Err extends Stdio> {
  readonly cwd?: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly stdin: In;
  readonly stdout: "pipe";
  readonly stderr: Err;
  readonly windowsVerbatimArguments?: boolean;
  readonly reportLaunch?: boolean;
  readonly expectedCanonicalCwd?: string;
}

interface OwnedProcess<In extends Stdio, Err extends Stdio> {
  readonly child: Bun.Subprocess<In, "pipe", Err>;
  readonly retire: () => Promise<boolean | void>;
  readonly whenRetired?: () => Promise<boolean>;
}

type GatedChild = Pick<Bun.Subprocess, "pid" | "exited" | "send" | "kill">;

/** No CLI code runs until the waiting supervisor is in its no-breakaway Job Object. */
export const startWindowsProcess = (
  child: GatedChild,
  message: ReturnType<typeof startMessage>,
  contain = containProcessUntilEmpty
) => {
  let closeJob: (() => Promise<boolean>) | undefined;

  try {
    closeJob = contain(child.pid);
    void child.exited.then(closeJob);
    child.send(message);

    return closeJob;
  } catch (error) {
    if (closeJob === undefined) child.kill("SIGKILL");
    else void closeJob();
    throw error;
  }
};

/** A killed supervisor can't reap, so the Daemon stops its orphans; the answer stays unconfirmed. */
const linuxRetirement = (child: Bun.Subprocess, owner: string) => {
  const stopOrphans = async () => {
    if (child.signalCode === null) return;

    try {
      const { stopLinuxOrphans } = await import("./linuxOrphans.ts");
      await stopLinuxOrphans(child, owner);
    } catch {
      // The orphans stay, which the unconfirmed retirement already says.
    }
  };

  const settled = child.exited.then(stopOrphans, stopOrphans);
  const retire = posixSupervisorRetirement(child);

  return async () => {
    const confirmed = await retire();

    if (!running(child)) await settled;

    return confirmed;
  };
};

const spawnSupervised = <In extends Stdio, Err extends Stdio>(
  argv: ReadonlyArray<string>,
  {
    windowsVerbatimArguments,
    reportLaunch,
    expectedCanonicalCwd,
    ...options
  }: OwnedOptions<In, Err>
): OwnedProcess<In, Err> => {
  const darwin = process.platform === "darwin";
  const owner = crypto.randomUUID();
  const env = childEnv(options.env);

  const message = startMessage(
    process.platform === "linux" ? { ...env, [OWNER_VARIABLE]: owner } : env,
    windowsVerbatimArguments,
    reportLaunch,
    expectedCanonicalCwd
  );

  const args = [options.cwd ?? process.cwd(), ...argv];
  let stopping = false;

  const child = Bun.spawn(
    [process.execPath, ...supervisorArgs(), ...(darwin ? [DARWIN_BOOTSTRAP] : []), ...args],
    {
      ...options,
      cwd: dirname(process.execPath),
      env: repositoryEnv(process.env, { BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" }),
      detached: process.platform !== "win32",
      serialization: "json",
      ipc(update, supervisor) {
        if (darwin && update === DARWIN_OWNER_READY) {
          try {
            supervisor.send(stopping ? STOP_PROCESS : message);
          } catch {
            supervisor.kill("SIGTERM");
          }
        }
      },
    }
  );

  if (process.platform === "win32") return { child, retire: startWindowsProcess(child, message) };

  const whenRetired = () =>
    child.exited.then(
      function exitedWithoutSignal() {
        return child.signalCode === null;
      },
      function exitUnknown() {
        return false;
      }
    );

  if (darwin) {
    const retire = posixSupervisorRetirement(child);

    return {
      child,
      whenRetired,
      retire: () => {
        stopping = true;

        return retire();
      },
    };
  }

  try {
    child.send(message);
  } catch (error) {
    child.kill("SIGTERM");
    throw error;
  }

  return { child, retire: linuxRetirement(child, owner), whenRetired };
};

/** Owns one CLI invocation; retirement must also be awaited after a successful exit. */
export const spawnOwnedProcess = <In extends Stdio, Err extends Stdio>(
  [program, ...args]: ReadonlyArray<string>,
  options: OwnedOptions<In, Err>,
  lookupEnv = options.env
): OwnedProcess<In, Err> => {
  if (process.platform === "linux" || process.platform === "win32" || process.platform === "darwin")
    return spawnSupervised([executableOf(program ?? "", lookupEnv), ...args], options);

  throw new Error("Process supervision is unavailable on this Host");
};
