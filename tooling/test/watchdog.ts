#!/usr/bin/env bun
/**
 * `bun test` with a stall watchdog: when the run prints nothing for
 * `POLARIS_TEST_STALL_S` seconds (default 300), it is killed, with its process
 * group, and the files still running are named, so a hang fails instead of waiting forever.
 *
 *   bun ../../tooling/test/watchdog.ts [bun test args…]
 *
 * With `--parallel=N` or `--isolate`, bun's reporter interleaves the files and never says
 * when one ends, so the watchdog adds a preload (`progress.ts`) that marks each file's start and end.
 *
 * Every run preloads `tmpdir.ts`: a temp root and POLARIS_HOME, never the caller's `~/.polaris`.
 *
 * Every file is isolated (`parallel.ts`); `POLARIS_TEST_PARALLEL=1` keeps isolation in serial runs.
 *
 * `--tier=fast|slow|nightly|all` (default all) picks the test files by tier (`tier.ts`). Runs that include
 * the fast tier end by listing the fast files over their 2 s budget (`budget.ts`). Runs that
 * include the slow tier also run matching `*.tear.ts` model tests (`tear.ts`, ADR 0143), unless
 * `--bun-only` is passed. Nightly files run only in the nightly tier.
 *
 * Tests in `quarantine.json` are skipped, and named; `--quarantined` runs only them (`quarantine.ts`).
 */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { reportBudget, timingsFor } from "./budget.ts";
import { pinTestEnvironment } from "./environment.ts";
import { PROGRESS_MARKER } from "./marker.ts";
import { parallelFlags } from "./parallel.ts";
import { killProcessTree } from "./process.ts";
import { currentOs, quarantinePlan, readQuarantine } from "./quarantine.ts";
import {
  discoverTearFiles,
  filterMatcher,
  onlyTearTargets,
  parseBunArgsForTear,
  runTear,
  selectTearFiles,
  unmatchedTearTargets,
} from "./tear.ts";
import { countNightlyFiles, includesFast, includesSlow, parseTier, tierFlags } from "./tier.ts";

/** What the run has shown so far, read from bun's per-file reporter and the progress markers. */
interface Progress {
  /** The file bun's last header named. */
  readonly current: string | null;
  /** Each file's last result. */
  readonly lastTest: ReadonlyMap<string, string>;
  /** Files started and not ended, from the markers. */
  readonly running: ReadonlySet<string>;
  /** The files that ended last, the latest last. */
  readonly ended: ReadonlyArray<string>;
  readonly started: boolean;
}

const initialProgress: Progress = {
  current: null,
  lastTest: new Map(),
  running: new Set(),
  ended: [],
  started: false,
};

/** Under GitHub Actions bun wraps each file header in a `::group::` log group. */
const FILE_HEADER = /^(?:::group::)?(\S.*\.(?:test|spec)\.[cm]?[jt]sx?):$/;

const TEST_LINE = /^\((?:pass|fail|skip|todo)\) /;

const MARKER_LINE = /^(start|end) (.+)$/;

/** A stall between files names the last few that ended: one of them left its worker busy. */
const ENDED_KEPT = 4;

const observeMarker = (progress: Progress, marker: string): Progress => {
  const [, kind, file] = MARKER_LINE.exec(marker) ?? [];

  if (!file) return progress;
  const running = new Set(progress.running);

  if (kind === "start") return { ...progress, running: running.add(file), started: true };
  running.delete(file);

  return { ...progress, running, ended: [...progress.ended, file].slice(-ENDED_KEPT) };
};

const observe = (progress: Progress, line: string): Progress => {
  if (line.startsWith(PROGRESS_MARKER))
    return observeMarker(progress, line.slice(PROGRESS_MARKER.length));

  const header = FILE_HEADER.exec(line)?.[1];

  if (header) return { ...progress, current: header, started: true };

  if (TEST_LINE.test(line) && progress.current) {
    const lastTest = new Map(progress.lastTest);

    lastTest.set(progress.current, line);

    return { ...progress, lastTest };
  }

  return progress;
};

const describeFile = (progress: Progress, file: string) => {
  const last = progress.lastTest.get(file);

  return last ? `${file}\n  last result: ${last}` : file;
};

const stallReport = (progress: Progress, seconds: number): string => {
  const head = `bun test stalled: no output for ${seconds}s, in`;
  const files = [...progress.running];
  const [only] = files;

  if (!only && progress.ended.length > 0)
    return `${head} no running test file, after: ${progress.ended.join(", ")}`;

  if (!only && progress.current) return `${head} ${describeFile(progress, progress.current)}`;

  if (!only) {
    const where = progress.started
      ? "a test file that has not reported yet"
      : "before the first test file reported";

    return `${head} ${where}`;
  }

  if (files.length === 1) return `${head} ${describeFile(progress, only)}`;

  const list = files.map((file) => `- ${describeFile(progress, file)}`).join("\n");

  return `${head} ${files.length} files still running:\n${list}`;
};

/** Bun's reporter hides file headers from coding agents, and the watchdog needs them. */
const AGENT_ENV = ["CLAUDECODE", "AI_AGENT", "CLAUDE_CODE_ENTRYPOINT", "CURSOR_AGENT"];

const quiet = AGENT_ENV.some((name) => process.env[name]);

const hidden = (line: string) =>
  line.startsWith(PROGRESS_MARKER) ||
  (quiet && (line.startsWith("(pass) ") || FILE_HEADER.test(line)));

const TIMEOUT = /^--timeout(?:=|$)/;

const DEFAULT_TIMEOUT = "--timeout=15000";

const NO_TESTS_OK = "--pass-with-no-tests";

/** The `bun test` args for a tier: a package may have no files in one tier. */
const tieredArgs = (given: ReturnType<typeof parseTier>, allowEmpty: boolean) => {
  const { tier, rest } = given;
  const timings = includesFast(tier) ? timingsFor(rest) : null;
  const needLenient = (tier !== "all" || allowEmpty) && !rest.includes(NO_TESTS_OK);
  const lenient = needLenient ? [NO_TESTS_OK] : [];

  return {
    rest,
    args: [...tierFlags(tier), ...lenient, ...(timings?.flags ?? []), ...rest],
    timings,
  };
};

const tearJobs = (
  args: ReadonlyArray<string>,
  env: Readonly<Record<string, string | undefined>>
): number | null => {
  const fromFlag = parseBunArgsForTear(args).jobs;

  if (fromFlag !== null) return fromFlag;
  const raw = env.POLARIS_TEST_PARALLEL?.trim();
  const parsed = raw ? Number(raw) : Number.NaN;

  return Number.isInteger(parsed) && parsed >= 1 ? parsed : null;
};

// Flush the reporter on normal exit, but a live grandchild may still hold either pipe.
const CHILD_OUTPUT_DRAIN_MS = 500;

const waitForTestExit = (child: ChildProcess, onExit: () => void) =>
  new Promise<number>((resolve, reject) => {
    let drain: ReturnType<typeof setTimeout> | undefined;

    child.once("error", reject);
    child.once("exit", (code) => {
      onExit();
      drain = setTimeout(() => {
        child.stdout?.destroy();
        child.stderr?.destroy();
        resolve(code ?? 1);
      }, CHILD_OUTPUT_DRAIN_MS);
    });
    child.once("close", (code) => {
      clearTimeout(drain);
      resolve(code ?? 1);
    });
  });

const runBunTest = async (
  args: ReadonlyArray<string>,
  quarantineMode: "skip" | "only" | undefined,
  stallSeconds: number
): Promise<{ readonly code: number; readonly stopped: boolean }> => {
  const env = { ...process.env };

  for (const name of AGENT_ENV) delete env[name];

  // Bun propagates --no-orphans via this variable; tests must own their child lifetimes.
  delete env.BUN_FEATURE_FLAG_NO_ORPHANS;

  if (quarantineMode) env.POLARIS_TEST_QUARANTINE = quarantineMode;

  // bun runs a preload once even when bunfig.toml names it too.
  const preload = [
    "--preload",
    join(import.meta.dir, "tmpdir.ts"),
    "--preload",
    join(import.meta.dir, "progress.ts"),
    ...(quarantineMode ? ["--preload", join(import.meta.dir, "quarantinePreload.ts")] : []),
  ];

  const timeout = args.some((arg) => TIMEOUT.test(arg)) ? [] : [DEFAULT_TIMEOUT];
  const home = mkdtempSync(join(tmpdir(), "polaris-test-env-"));

  // Bun.spawn without an explicit env inherits the startup environment, not the preload’s changes.
  pinTestEnvironment(env, home, join(home, ".polaris"));

  const child = spawn(process.execPath, ["test", ...preload, ...timeout, ...args], {
    env,
    detached: process.platform !== "win32",
    stdio: ["inherit", "pipe", "pipe"],
  });

  let interrupted: number | undefined;

  const interrupt = (code: number) => {
    interrupted ??= code;
    killProcessTree(child, "SIGKILL");
  };

  const onSigInt = () => interrupt(130);
  const onSigTerm = () => interrupt(143);

  process.on("SIGINT", onSigInt);
  process.on("SIGTERM", onSigTerm);

  let progress = initialProgress;
  let stalled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const arm = () => {
    clearTimeout(timer);

    if (child.exitCode !== null || child.signalCode !== null) return;

    timer = setTimeout(() => {
      stalled = true;
      console.error(`\n${stallReport(progress, stallSeconds)}`);
      killProcessTree(child, "SIGKILL");
    }, stallSeconds * 1000);
  };

  const follow = (stream: NodeJS.ReadableStream, write: (line: string) => void) =>
    createInterface({ input: stream }).on("line", (line) => {
      arm();
      progress = observe(progress, line);

      if (!hidden(line)) write(line);
    });

  follow(child.stdout, (line) => console.log(line));
  follow(child.stderr, (line) => console.error(line));
  arm();

  try {
    const code = await waitForTestExit(child, () => clearTimeout(timer));

    return {
      code: interrupted ?? (stalled ? 1 : code),
      stopped: stalled || interrupted !== undefined,
    };
  } finally {
    clearTimeout(timer);
    rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    process.off("SIGINT", onSigInt);
    process.off("SIGTERM", onSigTerm);
  }
};

const noModelTestsMessage = (targets: ReadonlyArray<string>, modelsEnabled: boolean) => {
  const why = modelsEnabled
    ? "No *.tear.ts model test in this package matches it, and -t does not select model tests."
    : "*.tear.ts model tests run in the slow and default tiers, without --bun-only.";

  return `Selected model tests would run 0 trials: ${targets.join(", ")}\n${why}`;
};

const BUN_ONLY = "--bun-only";

const skippedNightly = (args: ReadonlyArray<string>) => {
  const cwd = process.cwd();

  const matchers = parseBunArgsForTear(args).filters.map((filter) =>
    filterMatcher(/^\.[/\\]/.test(filter) ? resolve(cwd, filter) : filter, cwd)
  );

  const count = countNightlyFiles(
    cwd,
    (file) => matchers.length === 0 || matchers.some((m) => m(file))
  );

  if (count > 0) console.error(`Skipped ${count} nightly test file(s) (run with --tier=nightly).`);

  return count;
};

const run = async (requested: ReadonlyArray<string>): Promise<number> => {
  const bunOnly = requested.includes(BUN_ONLY);
  const given = requested.filter((arg) => arg !== BUN_ONLY);

  // Quarantine spans fast and slow unless the caller explicitly selects nightly.
  const quarantine = quarantinePlan(given, process.cwd(), readQuarantine(), currentOs());

  for (const line of quarantine.notice) console.error(line);

  if (quarantine.empty) {
    console.log("No quarantined test in this package on this OS.");

    return 0;
  }

  const parsedTier = parseTier(quarantine.args);
  const modelsEnabled = !bunOnly && quarantine.mode !== "only" && includesSlow(parsedTier.tier);

  const tearFiles = modelsEnabled
    ? selectTearFiles(discoverTearFiles(process.cwd()), parsedTier.rest)
    : [];

  const unmatched =
    quarantine.mode === "only" ? [] : unmatchedTearTargets(tearFiles, parsedTier.rest);

  if (unmatched.length > 0) {
    console.error(noModelTestsMessage(unmatched, modelsEnabled));

    return 1;
  }

  const omitted = parsedTier.tier === "nightly" ? 0 : skippedNightly(parsedTier.rest);
  const tiered = tieredArgs(parsedTier, tearFiles.length > 0 || omitted > 0);
  const scheduling = parallelFlags(tiered.args, process.env);
  const args = [...scheduling, ...tiered.args];
  const stallSeconds = Number(process.env.POLARIS_TEST_STALL_S ?? 300);

  let bunCode = 0;

  if (!(tearFiles.length > 0 && onlyTearTargets(tiered.rest))) {
    const bunResult = await runBunTest(args, quarantine.mode, stallSeconds);
    const timings = tiered.timings?.read() ?? null;

    if (bunResult.stopped) return bunResult.code;

    reportBudget(timings, process.cwd(), process.env);
    bunCode = bunResult.code;
  } else {
    tiered.timings?.read();
  }

  if (tearFiles.length === 0) return bunCode;

  const tearCode = await runTear({
    cwd: process.cwd(),
    files: tearFiles,
    env: process.env,
    // Adding Bun's serial isolation must not change Tear's independent default worker count.
    jobs: tearJobs(scheduling[0] === "--parallel=1" ? tiered.args : args, process.env),
    stallSeconds,
  });

  return bunCode !== 0 ? bunCode : tearCode;
};

if (import.meta.main) process.exit(await run(process.argv.slice(2)));
