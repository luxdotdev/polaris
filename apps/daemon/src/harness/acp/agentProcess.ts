import { executableOf } from "../../platform/executable.ts";
import { spawnOwnedProcess } from "../../platform/reaper/index.ts";
import type { OwnedProcessTree } from "../../platform/reaper/tree.ts";
import { harnessEnv } from "../environment.ts";

type AgentChild = Bun.Subprocess<"pipe", "pipe", "pipe">;

interface AgentProcess {
  readonly child: AgentChild;
  readonly retire?: () => Promise<boolean | void>;
  readonly capture?: () => void;
  readonly tree?: OwnedProcessTree;
  readonly watchTurn?: (() => () => void) | undefined;
}

const stdio = {
  stdin: "pipe" as const,
  stdout: "pipe" as const,
  stderr: "pipe" as const,
};

export const spawnAgentProcess = (
  argv: ReadonlyArray<string>,
  dedicated: boolean
): AgentProcess => {
  const env = harnessEnv();

  if (dedicated) {
    const { watchActivity, ...agent } = spawnOwnedProcess(argv, {
      ...stdio,
      env,
      confirmToolForks: true,
    });

    return { ...agent, watchTurn: watchActivity };
  }

  const [program, ...args] = argv;

  return { child: Bun.spawn([executableOf(program ?? "", env), ...args], { ...stdio, env }) };
};
