import { Effect, Option } from "effect";
import { harnessEnv } from "../environment.ts";
import type { HarnessProbe } from "../HarnessDriver.ts";
import { claudeNotFound } from "./notInstalled.ts";

export const defaultRunVersion = async (path: string) => {
  const proc = Bun.spawn([path, "--version"], {
    env: harnessEnv(),
    stdin: "ignore",
    stdout: "pipe",
    stderr: "ignore",
    timeout: 10_000,
  });

  const stdout = await new Response(proc.stdout).text();

  return { exitCode: await proc.exited, stdout };
};

/** `2.1.283 (Claude Code)` → `2.1.283`. */
export const parseVersion = (stdout: string): string | null =>
  /(\d+\.\d+\.\d+[^\s]*)/.exec(stdout)?.[1] ?? null;

export const claudeProbe = (
  claudePath: () => string | null,
  runVersion = defaultRunVersion
): Effect.Effect<HarnessProbe> =>
  Effect.gen(function* () {
    const path = claudePath();

    if (path === null) return { available: false, version: null, detail: claudeNotFound() };
    const result = yield* Effect.tryPromise(() => runVersion(path)).pipe(Effect.option);

    if (Option.isNone(result) || result.value.exitCode !== 0)
      return { available: false, version: null, detail: `\`${path} --version\` failed` };

    return { available: true, version: parseVersion(result.value.stdout), detail: path };
  }).pipe(Effect.withSpan("ClaudeDriver.probe"));
