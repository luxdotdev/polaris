import { win32 } from "node:path";
import { TerminalCompletionError, type TerminalCompletionGenerate } from "@polaris/protocol";
import { Predicate } from "effect";
import { pathOf } from "../../platform/executable.ts";
import { encodePowershell, envValue, shellCommand, system32 } from "../../platform/processes.ts";
import { collectUntilRetired } from "../../platform/reaper/command.ts";
import { spawnOwnedProcess } from "../../platform/reaper/index.ts";
import { childEnv, repositoryEnv } from "../../service/childEnv.ts";
import { loginShell, programIn, windowsShell } from "../shell.ts";
import type { TerminalEnvironment } from "../Terminals.ts";

export type Request = typeof TerminalCompletionGenerate.payloadSchema.Type;

export type Output = Omit<typeof TerminalCompletionGenerate.successSchema.Type, "cached">;

export type Result = Output | TerminalCompletionError;

const OUTPUT_BYTES = 256 * 1024;

const colors = { TERM: "xterm-256color", COLORTERM: "truecolor" };

const commandEnvironment = (mode: TerminalEnvironment) => {
  if (mode === "user") return childEnv({ ...process.env, ...colors });
  const env = repositoryEnv(process.env, colors);
  const fallback = process.platform === "win32" ? system32("", env) : "/usr/bin:/bin";

  return pathOf(env) ? env : { ...env, PATH: fallback };
};

const shellScript = (script: string, env: ReturnType<typeof commandEnvironment>) => {
  if (process.platform !== "win32") return { argv: [loginShell(), "-c", script] };

  const [shell = "cmd.exe"] = windowsShell({
    find: (name) => programIn(process.cwd(), name, env),
    comSpec: envValue(env, "ComSpec"),
  });

  if (/^cmd(?:\.exe)?$/i.test(win32.basename(shell))) return shellCommand(script, "win32", env);

  return {
    argv: [shell, "-NoProfile", "-NonInteractive", "-EncodedCommand", encodePowershell(script)],
  };
};

const command = (script: Request["script"], env: ReturnType<typeof commandEnvironment>) =>
  Predicate.isString(script) ? shellScript(script, env) : { argv: script };

const readOutput = async (
  read: () => Promise<IteratorResult<Uint8Array, Uint8Array | undefined>>
) => {
  const decoder = new TextDecoder();
  let remaining = OUTPUT_BYTES;
  let stdout = "";
  let truncated = false;

  while (true) {
    const chunk = await read();

    if (chunk.done) return { stdout: stdout + decoder.decode(), truncated };

    if (chunk.value.byteLength > remaining) truncated = true;

    if (remaining === 0) continue;

    const prefix = chunk.value.subarray(0, remaining);
    remaining -= prefix.byteLength;
    stdout += decoder.decode(prefix, { stream: true });
  }
};

export const interrupted = () =>
  new TerminalCompletionError({ message: "Generator was interrupted" });

export const runGenerator = async (
  request: Request,
  cwd: string,
  mode: TerminalEnvironment,
  signal: AbortSignal
): Promise<Result> => {
  const env = commandEnvironment(mode);
  const execution = command(request.script, env);
  const [program, ...args] = execution.argv;
  const executable = program ? programIn(cwd, program, env) : null;

  if (executable === null)
    return new TerminalCompletionError({ message: "Generator executable not found" });

  if (process.platform === "win32" && /\.(?:bat|cmd)$/i.test(executable))
    return new TerminalCompletionError({ message: "Generator argv requires a native executable" });

  const owned = spawnOwnedProcess([executable, ...args], {
    cwd,
    env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "ignore",
    windowsVerbatimArguments:
      "windowsVerbatimArguments" in execution && execution.windowsVerbatimArguments === true,
  });

  const reader = owned.child.stdout.getReader();

  try {
    return await collectUntilRetired<Result>(
      owned,
      { signal, timeoutMs: Math.min(request.timeoutMs ?? 1_000, 5_000) },
      async () => {
        const [output, exitCode] = await Promise.all([
          readOutput(() => reader.read()),
          owned.child.exited,
        ]);

        return { ...output, exitCode };
      },
      (reason) => new TerminalCompletionError({ message: `Generator ${reason}` })
    );
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
};
