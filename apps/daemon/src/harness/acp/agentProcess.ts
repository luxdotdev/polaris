import { fileURLToPath } from "node:url";
import { isEmbeddedPath } from "../../platform/detect.ts";
import { executableOf } from "../../platform/executable.ts";
import { ownProcessGroup } from "../../platform/processes.ts";
import { containProcessUntilEmpty } from "../../platform/windowsNative.ts";
import { harnessEnv } from "../environment.ts";
import { trackDarwinAgent } from "./darwinAgent.ts";
import { newOwner, OWNER_ENV } from "./darwinOwnership.ts";
import { type DedicatedProcessTree, running } from "./dedicatedProcess.ts";
import { START_AGENT, STOP_AGENT } from "./supervisor.ts";

type AgentChild = Bun.Subprocess<"pipe", "pipe", "pipe">;

type WindowsChild = Pick<AgentChild, "pid" | "exited" | "send" | "kill">;

interface AgentProcess {
  readonly child: AgentChild;
  readonly retire?: () => Promise<boolean | void>;
  readonly tree?: DedicatedProcessTree;
  readonly capture?: () => void;
  readonly watchTurn?: () => () => void;
}

/** No Harness code runs until the waiting supervisor is in its no-breakaway Job Object. */
export const startWindowsAgent = (child: WindowsChild, contain = containProcessUntilEmpty) => {
  let closeJob: (() => Promise<boolean>) | undefined;

  try {
    closeJob = contain(child.pid);
    void child.exited.then(closeJob);
    child.send(START_AGENT);

    return closeJob;
  } catch (error) {
    if (closeJob === undefined) child.kill("SIGKILL");
    else void closeJob();
    throw error;
  }
};

const supervisorArgs = () =>
  isEmbeddedPath(import.meta.path)
    ? ["acp-supervisor"]
    : [fileURLToPath(new URL("../../main.ts", import.meta.url)), "acp-supervisor"];

const detachAgent = {
  stdin: "pipe" as const,
  stdout: "pipe" as const,
  stderr: "pipe" as const,
};

const spawnSupervised = (argv: ReadonlyArray<string>): AgentProcess => {
  const child = Bun.spawn([process.execPath, ...supervisorArgs(), ...argv], {
    ...detachAgent,
    env: harnessEnv(),
    detached: ownProcessGroup(),
    serialization: "json",
    ipc() {},
  });

  if (process.platform === "win32") return { child, retire: startWindowsAgent(child) };

  try {
    child.send(START_AGENT);
  } catch (error) {
    child.kill("SIGTERM");
    throw error;
  }

  return {
    child,
    retire: async () => {
      if (running(child)) {
        try {
          child.send(STOP_AGENT);
        } catch {
          child.kill("SIGTERM");
        }
      }

      await child.exited;
    },
  };
};

export const spawnAgentProcess = (
  argv: ReadonlyArray<string>,
  dedicated: boolean
): AgentProcess => {
  if (dedicated && (process.platform === "win32" || process.platform === "linux"))
    return spawnSupervised(argv);

  const owner = dedicated ? newOwner() : undefined;
  const env = harnessEnv();

  if (owner !== undefined) env[OWNER_ENV] = owner;
  const [program, ...args] = argv;

  const child = Bun.spawn([executableOf(program ?? "", env), ...args], {
    ...detachAgent,
    env,
    detached: dedicated,
  });

  return owner === undefined ? { child } : { child, ...trackDarwinAgent(child, owner) };
};
