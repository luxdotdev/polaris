import { childEnv, repositoryEnv } from "../../service/childEnv.ts";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { isEmbeddedPath } from "../detect.ts";
import { executableOf } from "../executable.ts";
import { containProcessUntilEmpty } from "../windowsNative.ts";
import { trackDarwinProcess } from "./darwin.ts";
import { newOwner, OWNER_ENV } from "./darwinOwnership.ts";
import { startMessage, STOP_PROCESS } from "./messages.ts";
import { type OwnedProcessTree, running } from "./tree.ts";

type Stdio = "pipe" | "ignore";

interface OwnedOptions<In extends Stdio, Err extends Stdio> {
  readonly cwd?: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly stdin: In;
  readonly stdout: "pipe";
  readonly stderr: Err;
}

interface OwnedProcess<In extends Stdio, Err extends Stdio> {
  readonly child: Bun.Subprocess<In, "pipe", Err>;
  readonly retire: () => Promise<boolean | void>;
  readonly tree?: OwnedProcessTree;
  readonly capture?: () => void;
  readonly watchActivity?: () => () => void;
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

const supervisorArgs = () =>
  isEmbeddedPath(import.meta.path)
    ? ["process-supervisor"]
    : [
        "--no-env-file",
        fileURLToPath(new URL("../../main.ts", import.meta.url)),
        "process-supervisor",
      ];

const spawnSupervised = <In extends Stdio, Err extends Stdio>(
  argv: ReadonlyArray<string>,
  options: OwnedOptions<In, Err>
): OwnedProcess<In, Err> => {
  const child = Bun.spawn(
    [process.execPath, ...supervisorArgs(), options.cwd ?? process.cwd(), ...argv],
    {
      ...options,
      cwd: dirname(process.execPath),
      env: repositoryEnv(process.env, { BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0" }),
      detached: process.platform === "linux",
      serialization: "json",
      ipc() {},
    }
  );

  const message = startMessage(childEnv(options.env));

  if (process.platform === "win32") return { child, retire: startWindowsProcess(child, message) };

  try {
    child.send(message);
  } catch (error) {
    child.kill("SIGTERM");
    throw error;
  }

  let retirement: Promise<boolean> | undefined;

  const stop = async () => {
    if (running(child)) {
      try {
        child.send(STOP_PROCESS);
      } catch {
        child.kill("SIGTERM");
      }
    }

    await child.exited;

    return child.signalCode === null;
  };

  return { child, retire: () => (retirement ??= stop()) };
};

/** Owns one CLI invocation; retirement must also be awaited after a successful exit. */
export const spawnOwnedProcess = <In extends Stdio, Err extends Stdio>(
  [program, ...args]: ReadonlyArray<string>,
  options: OwnedOptions<In, Err>,
  lookupEnv = options.env
): OwnedProcess<In, Err> => {
  if (process.platform === "linux" || process.platform === "win32")
    return spawnSupervised([executableOf(program ?? "", lookupEnv), ...args], options);

  if (process.platform !== "darwin")
    throw new Error("Process supervision is unavailable on this Host");
  const owner = newOwner();

  const child = Bun.spawn([executableOf(program ?? "", lookupEnv), ...args], {
    ...options,
    detached: true,
    env: { ...childEnv(options.env), [OWNER_ENV]: owner },
  });

  const tracking = trackDarwinProcess(child, owner);
  void child.exited.then(tracking.retire);

  return { child, ...tracking };
};
