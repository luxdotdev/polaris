#!/usr/bin/env bun
import { existsSync, statSync } from "node:fs";
import { availableParallelism } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";

const WATCHDOG = join(import.meta.dir, "watchdog.ts");

const USAGE = "Usage: bun tooling/test/stress.ts <file…> [--runs 20] [--load]";

const TEST_RESULT = /^\((pass|fail|skip|todo)\) (.*?)(?: \[\d+(?:\.\d+)?(?:ms|s)\])?$/;

const optionsFor = (args: Array<string>) => {
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: { runs: { type: "string", default: "20" }, load: { type: "boolean" } },
  });

  const runs = Number(values.runs);

  if (!Number.isSafeInteger(runs) || runs < 1) throw new Error("--runs must be a positive integer");

  if (positionals.length === 0) throw new Error("Provide at least one test file");

  const files = positionals.map((arg) => {
    const path = resolve(arg);

    if (
      !/\.(test|spec)\.[cm]?[jt]sx?$/.test(path) ||
      !statSync(path, { throwIfNoEntry: false })?.isFile()
    )
      throw new Error(`Not a test file: ${arg}`);

    return { path, label: arg, cwd: testCwd(path) };
  });

  return { files, runs, load: values.load ?? false };
};

// Run with the package's Bun preloads, even when launched from the repository root.
const testCwd = (path: string): string => {
  for (let dir = dirname(path); ; dir = dirname(dir)) {
    if (existsSync(join(dir, "bunfig.toml"))) return dir;

    if (dirname(dir) === dir) return dirname(path);
  }
};

const startLoad = () =>
  Bun.spawn([process.execPath, "--no-orphans", "-e", "for (;;) {}"], {
    stdin: "ignore",
    stdout: "ignore",
    stderr: "inherit",
  });

const startTest = ({ path, cwd }: { readonly path: string; readonly cwd: string }) => {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    FORCE_COLOR: "0",
    NO_COLOR: "1",
    GITHUB_ACTIONS: "",
  };

  for (const key of [
    "CLAUDECODE",
    "AI_AGENT",
    "CLAUDE_CODE_ENTRYPOINT",
    "CURSOR_AGENT",
    "BUN_FEATURE_FLAG_NO_ORPHANS",
  ])
    delete env[key];

  return Bun.spawn([process.execPath, WATCHDOG, "--parallel=1", `./${relative(cwd, path)}`], {
    cwd,
    env,
    stdout: "inherit",
    stderr: "pipe",
  });
};

interface Result {
  readonly name: string;
  pass: number;
  fail: number;
  skip: number;
  todo: number;
}

const record = (results: Map<string, Result>, output: string) => {
  const occurrences = new Map<string, number>();

  for (const line of output.split(/\r?\n/)) {
    const [, outcome, name] = TEST_RESULT.exec(line) ?? [];

    if (name === undefined) continue;
    const occurrence = (occurrences.get(name) ?? 0) + 1;
    const key = JSON.stringify([name, occurrence]);
    const result = results.get(key) ?? { name, pass: 0, fail: 0, skip: 0, todo: 0 };

    occurrences.set(name, occurrence);

    if (outcome === "pass" || outcome === "fail" || outcome === "skip" || outcome === "todo")
      result[outcome]++;
    results.set(key, result);
  }
};

const report = (
  label: string,
  attempts: number,
  failures: number,
  results: Map<string, Result>
) => {
  console.log(`${label}: ${attempts - failures}/${attempts} runs passed`);

  for (const { name, pass, fail, skip, todo } of results.values())
    console.log(`  ${pass} pass, ${fail} fail, ${skip} skip, ${todo} todo — ${name}`);
};

const trial = async (file: ReturnType<typeof optionsFor>["files"][number], signal: AbortSignal) => {
  const child = startTest(file);
  const stop = () => child.kill("SIGTERM");

  signal.addEventListener("abort", stop, { once: true });

  try {
    const [code, output] = await Promise.all([child.exited, new Response(child.stderr).text()]);

    return { code, output };
  } finally {
    signal.removeEventListener("abort", stop);

    if (child.exitCode === null) stop();
    await child.exited;
  }
};

const runFile = async (
  file: ReturnType<typeof optionsFor>["files"][number],
  runs: number,
  signal: AbortSignal
) => {
  const results = new Map<string, Result>();
  let failures = 0;
  let attempts = 0;

  while (attempts < runs && !signal.aborted) {
    const { code, output } = await trial(file, signal);

    if (signal.aborted) break;

    attempts++;
    record(results, output);

    if (code === 0) continue;

    failures++;
    console.error(`${file.label} (${attempts}/${runs}) exited ${code}:\n${output.trimEnd()}`);
  }

  report(file.label, attempts, failures, results);

  return failures;
};

const stress = async ({ files, runs, load }: ReturnType<typeof optionsFor>) => {
  const burners: Array<ReturnType<typeof startLoad>> = [];
  const controller = new AbortController();
  let interrupted = 0;

  const stopLoad = () => {
    for (const child of burners) child.kill("SIGKILL");
  };

  const interrupt = (exitCode: number) => {
    if (interrupted) return;

    interrupted = exitCode;
    stopLoad();
    controller.abort();
  };

  const onInt = () => interrupt(130);

  const onTerm = () => interrupt(143);

  process.on("SIGINT", onInt);
  process.on("SIGTERM", onTerm);

  try {
    if (load) {
      const cores = availableParallelism();

      for (let n = 0; n < cores; n++) burners.push(startLoad());
      console.log(`Started ${cores} CPU load processes.`);
    }

    let failures = 0;

    for (const file of files) {
      failures += await runFile(file, runs, controller.signal);

      if (interrupted) break;
    }

    return interrupted || (failures > 0 ? 1 : 0);
  } finally {
    stopLoad();
    await Promise.all(burners.map((child) => child.exited));
    process.off("SIGINT", onInt);
    process.off("SIGTERM", onTerm);
  }
};

if (import.meta.main) {
  try {
    process.exitCode = await stress(optionsFor(process.argv.slice(2)));
  } catch (error) {
    console.error(`${String(error)}\n${USAGE}`);
    process.exitCode = 1;
  }
}
