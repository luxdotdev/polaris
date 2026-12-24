import { resolve, win32 } from "node:path";
import { TerminalCompletionError, type TerminalCompletionGenerate } from "@polaris/protocol";
import { Predicate } from "effect";
import { resolveHostPath } from "../../files/fs.ts";
import { pathOf } from "../../platform/executable.ts";
import { encodePowershell, envValue, shellCommand, system32 } from "../../platform/processes.ts";
import { collectWithRetirement } from "../../platform/reaper/command.ts";
import { spawnOwnedProcess } from "../../platform/reaper/index.ts";
import { INVALID_GENERATOR_CWD, PROCESS_STARTED } from "../../platform/reaper/messages.ts";
import { childEnv, repositoryEnv } from "../../service/childEnv.ts";
import { loginShell, programIn, windowsShell } from "../shell.ts";
import type { TerminalEnvironment } from "../Terminals.ts";
import { invalidDirectory } from "./directories.ts";
import { abortError, failed } from "./errors.ts";
import type { Retirement } from "./requests.ts";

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

/** Shell syntax that ends a word, and `=`, so `--dir=path` names its path. */
const WORD_BREAK = /[\s'"`;|&()<>{}$=]+/;

const pathFrom = (cwd: string, word: string) =>
  word.startsWith("~") ? resolveHostPath(word) : resolve(cwd, word);

/**
 * The paths a script may run or read: the program it starts, and each argument and shell word
 * taken as a path from `cwd`. A path the shell only builds as it runs isn't among them.
 */
export const namedPaths = (script: Request["script"], cwd: string): ReadonlyArray<string> => {
  const args = Predicate.isString(script) ? [script] : script;
  const words = args.flatMap((arg) => [arg, ...arg.split(WORD_BREAK)]).filter((word) => word);
  const paths = new Set(words.map((word) => pathFrom(cwd, word)));
  const program = Predicate.isString(script) ? undefined : script[0];
  const executable = program ? programIn(cwd, program, commandEnvironment("user")) : null;

  if (executable !== null) paths.add(executable);

  return [...paths];
};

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

const retired = (result: Result): Retirement<Result> => ({ retired: true, result });

const launchFailed = () =>
  new TerminalCompletionError({ message: "Generator executable could not be started" });

const startGenerator = (script: Request["script"], cwd: string, mode: TerminalEnvironment) => {
  const env = commandEnvironment(mode);
  const execution = command(script, env);
  const [program, ...args] = execution.argv;
  const executable = program ? programIn(cwd, program, env) : null;

  if (executable === null)
    return new TerminalCompletionError({ message: "Generator executable not found" });

  if (process.platform === "win32" && /\.(?:bat|cmd)$/i.test(executable))
    return new TerminalCompletionError({ message: "Generator argv requires a native executable" });

  if ([executable, ...args].some((arg) => arg.includes("\0"))) return launchFailed();

  try {
    return spawnOwnedProcess([executable, ...args], {
      cwd,
      env,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      reportLaunch: true,
      expectedCanonicalCwd: cwd,
      windowsVerbatimArguments:
        "windowsVerbatimArguments" in execution && execution.windowsVerbatimArguments === true,
    });
  } catch {
    return launchFailed();
  }
};

export const runGenerator = async (
  script: Request["script"],
  cwd: string,
  mode: TerminalEnvironment,
  signal: AbortSignal
): Promise<Retirement<Result>> => {
  if (signal.aborted) return retired(abortError(signal));
  const owned = startGenerator(script, cwd, mode);

  if (owned instanceof TerminalCompletionError) return retired(owned);
  const reader = owned.child.stdout.getReader();

  try {
    const result = await collectWithRetirement<Result>(
      owned,
      { signal },
      async () => {
        const [output, exitCode, status] = await Promise.all([
          readOutput(() => reader.read()),
          owned.child.exited,
          new Response(owned.child.stderr).text(),
        ]);

        if (status === PROCESS_STARTED) return { ...output, exitCode };

        if (status === `${INVALID_GENERATOR_CWD}\n`) return invalidDirectory();

        return launchFailed();
      },
      () => abortError(signal)
    );

    if (!result.retired)
      return owned.whenRetired === undefined
        ? { retired: false }
        : { retired: false, whenRetired: owned.whenRetired() };

    return retired(result.outcome.status === "fulfilled" ? result.outcome.value : failed());
  } finally {
    await reader.cancel().catch(function ignoreCancelFailure() {
      return undefined;
    });
    reader.releaseLock();
  }
};
