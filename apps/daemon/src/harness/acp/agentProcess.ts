import { executableOf } from "../../platform/executable.ts";
import { spawnOwnedProcess } from "../../platform/reaper/index.ts";
import { harnessEnv } from "../environment.ts";

type AgentChild = Bun.Subprocess<"pipe", "pipe", "pipe">;

interface AgentProcess {
  readonly child: AgentChild;
  readonly retire?: () => Promise<boolean | void>;
}

const stdio = {
  stdin: "pipe" as const,
  stdout: "pipe" as const,
  stderr: "pipe" as const,
};

export const spawnAgentProcess = (
  argv: ReadonlyArray<string>,
  dedicated: boolean,
  extraEnv?: Readonly<Record<string, string>>
): AgentProcess => {
  const env = harnessEnv(extraEnv === undefined ? process.env : { ...process.env, ...extraEnv });

  if (dedicated) return spawnOwnedProcess(argv, { ...stdio, env });

  const [program, ...args] = argv;

  return { child: Bun.spawn([executableOf(program ?? "", env), ...args], { ...stdio, env }) };
};
