#!/usr/bin/env bun
/**
 * Tear model-test runner for `watchdog.ts` (slow/all tiers) and the root `test:tear` script.
 *
 *   bun tooling/test/tear.ts [paths…] [tear test flags…]   run all (or matching) `*.tear.ts` model tests
 *
 * `POLARIS_TEAR_RUNS` sets the trial count (default 200); `POLARIS_TEAR_SEED` fixes the seed.
 * A model's committed finds (`<name>.tear.regressions.json`) replay before it explores.
 */
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { createInterface } from "node:readline";
import { resolveTearBinaryPath } from "@anomaly/tear";
import { Match, Schema } from "effect";
import { killProcessTree } from "./process.ts";
import {
  readTearRegressions,
  regressionEntryIn,
  TEAR_REGRESSIONS_FILE,
  tearFileOf,
  type TearRegression,
} from "./tearRegressions.ts";
import { schedulesForSource } from "./tearSchedules.ts";

export { schedulesForSource };

/** Default trials per `*.tear.ts` file (ADR 0143). */
export const DEFAULT_TEAR_RUNS = 200;

export const TEAR_FILE = /\.tear\.ts$/;

const ROOT = resolve(import.meta.dir, "../..");

const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "out",
  "target",
  ".next",
  ".turbo",
  ".tear-failures",
]);

/** `bun test` flags that consume the next argument when not written as `--flag=value`. */
const BUN_VALUE_FLAGS = new Set([
  "--timeout",
  "-t",
  "--test-name-pattern",
  "--preload",
  "-r",
  "--rerun-each",
  "--retry",
  "--max-concurrency",
  "--reporter",
  "--reporter-outfile",
  "--coverage-reporter",
  "--coverage-dir",
  "--path-ignore-patterns",
  "--changed",
  "--parallel-delay",
  "--shard",
  "--timings",
  "--cwd",
  "-c",
  "--config",
  "--env-file",
]);

/** `bun test` flags that take an optional numeric argument (`--bail 1` or bare `--bail`). */
const BUN_OPTIONAL_NUM_FLAGS = new Set(["--bail", "--parallel"]);

/** `tear test` flags that consume the next argument when not written as `--flag=value`. */
const TEAR_VALUE_FLAGS = new Set([
  "--runs",
  "--time",
  "--seed",
  "--seeds",
  "--max-steps",
  "--weight",
  "--schedule",
  "--masks",
  "--quiet-runs",
  "--max-trials",
  "--max-stalls",
  "--bug-name",
  "--replay",
  "--shrink",
  "--test",
  "--record",
  "--jobs",
  "--listen",
  "--conditions",
  "--out",
  "--host",
]);

const DIGITS = /^\d+$/;

const SHARD_VALUE = /^(\d+)\/(\d+)$/;

const PROGRESS_LINE = /^tear: .* runs,/;

export interface ShardSpec {
  readonly index: number;
  readonly total: number;
}

export interface ParsedBunArgs {
  readonly filters: ReadonlyArray<string>;
  readonly shard: ShardSpec | null;
  readonly jobs: number | null;
  readonly hasTestNameFilter: boolean;
}

const toPosix = (value: string) => value.replaceAll("\\", "/").replace(/^\.\//, "");

const parseShard = (value: string): ShardSpec | null => {
  const match = SHARD_VALUE.exec(value);

  if (match === null) return null;
  const index = Number(match[1]);
  const total = Number(match[2]);

  return index >= 1 && total >= 1 && index <= total ? { index, total } : null;
};

const parsePositiveInt = (value: string, name: string): number => {
  const parsed = Number(value);

  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`${name} must be a whole number, 1 or more: "${value}"`);
  }

  return parsed;
};

/** Reads `POLARIS_TEAR_RUNS`, defaulting to 200. */
export const parseTearRuns = (env: Readonly<Record<string, string | undefined>>): number => {
  const raw = env.POLARIS_TEAR_RUNS?.trim();

  return raw ? parsePositiveInt(raw, "POLARIS_TEAR_RUNS") : DEFAULT_TEAR_RUNS;
};

/** Reads `POLARIS_TEAR_SEED` when set; null otherwise. */
export const parseTearSeed = (env: Readonly<Record<string, string | undefined>>): string | null => {
  const raw = env.POLARIS_TEAR_SEED?.trim();

  if (!raw) return null;

  if (!DIGITS.test(raw))
    throw new Error(`POLARIS_TEAR_SEED must be a non-negative integer: "${raw}"`);

  return raw;
};

const readInlineFlag = (arg: string) => {
  const eq = arg.indexOf("=");

  return eq === -1
    ? { flag: arg, value: undefined }
    : { flag: arg.slice(0, eq), value: arg.slice(eq + 1) };
};

const consumeFlagValue = (flag: string, inline: string | undefined, next: string | undefined) => {
  if (inline !== undefined) return { value: inline, step: 0 };

  if (BUN_VALUE_FLAGS.has(flag)) return { value: next, step: next !== undefined ? 1 : 0 };

  if (BUN_OPTIONAL_NUM_FLAGS.has(flag) && next !== undefined && DIGITS.test(next)) {
    return { value: next, step: 1 };
  }

  return { value: undefined, step: 0 };
};

/** Extracts path filters, `--shard`, `--parallel` and `-t` from `bun test` args. */
export const parseBunArgsForTear = (args: ReadonlyArray<string>): ParsedBunArgs => {
  const filters: Array<string> = [];
  let shard: ShardSpec | null = null;
  let jobs: number | null = null;
  let hasTestNameFilter = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;

    if (!arg.startsWith("-")) {
      filters.push(arg);
      continue;
    }

    const { flag, value: inline } = readInlineFlag(arg);
    const { value, step } = consumeFlagValue(flag, inline, args[i + 1]);
    i += step;

    if (flag === "-t" || flag === "--test-name-pattern") hasTestNameFilter = true;
    else if (flag === "--shard" && value !== undefined) shard = parseShard(value);
    else if (flag === "--parallel" && value !== undefined && DIGITS.test(value))
      jobs = Number(value);
  }

  return { filters, shard, jobs, hasTestNameFilter };
};

/**
 * Walks `dir` recursively and returns sorted POSIX relative paths of every `*.tear.ts` file. A
 * regressions file with no model test beside it throws: nothing would replay it.
 */
export const discoverTearFiles = (dir: string): ReadonlyArray<string> => {
  const found: Array<string> = [];
  const orphans: Array<string> = [];

  const visit = (current: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) visit(join(current, entry.name));
        continue;
      }

      if (entry.isFile() && TEAR_FILE.test(entry.name)) {
        found.push(relative(dir, join(current, entry.name)).split(sep).join("/"));
      }

      if (
        TEAR_REGRESSIONS_FILE.test(entry.name) &&
        !existsSync(join(current, tearFileOf(entry.name)))
      )
        orphans.push(join(current, entry.name));
    }
  };

  if (existsSync(dir)) visit(dir);

  if (orphans.length > 0)
    throw new Error(
      `No model test replays ${orphans.join(", ")}: rename it with its *.tear.ts file, or delete it.`
    );

  return found.toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0));
};

type FileMatcher = (file: string) => boolean;

const matchesNothing: FileMatcher = () => false;

const realpathOrNull = (path: string): string | null => {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
};

/**
 * A path filter as a test on discovered files (POSIX paths relative to `cwd`). A relative filter
 * matches by substring; an absolute one must exist under `cwd` and names that file or directory exactly.
 */
export const filterMatcher = (filter: string, cwd: string): FileMatcher => {
  if (!isAbsolute(filter)) {
    const shorthand = toPosix(filter);

    return (file) => file.includes(shorthand);
  }

  const real = realpathOrNull(filter);
  const root = realpathOrNull(cwd);

  if (real === null || root === null) return matchesNothing;
  const rel = relative(root, real);

  if (isAbsolute(rel) || rel.split(sep)[0] === "..") return matchesNothing;
  const exact = toPosix(rel);

  if (statSync(real).isFile()) return (file) => file === exact;

  return (file) => exact === "" || file.startsWith(`${exact}/`);
};

/** Filters and shards discovered `*.tear.ts` files to match a `watchdog.ts` invocation. */
export const selectTearFiles = (
  files: ReadonlyArray<string>,
  bunArgs: ReadonlyArray<string>,
  cwd: string = process.cwd()
): ReadonlyArray<string> => {
  const parsed = parseBunArgsForTear(bunArgs);

  if (parsed.hasTestNameFilter) return [];

  const matchers = parsed.filters.map((filter) => filterMatcher(filter, cwd));

  const matched =
    matchers.length === 0 ? files : files.filter((file) => matchers.some((match) => match(file)));

  if (parsed.shard === null) return matched;
  const { index, total } = parsed.shard;

  return matched.filter((_, position) => position % total === index - 1);
};

/**
 * `*.tear.ts` path filters in `bunArgs` that select no model test in `files` (a missing file, a
 * path outside `cwd`, or `-t`); `bun test` alone would run 0 tests for them and pass.
 */
export const unmatchedTearTargets = (
  files: ReadonlyArray<string>,
  bunArgs: ReadonlyArray<string>,
  cwd: string = process.cwd()
): ReadonlyArray<string> => {
  const { filters, hasTestNameFilter } = parseBunArgsForTear(bunArgs);

  return filters.filter((filter) => {
    if (!TEAR_FILE.test(toPosix(filter))) return false;
    const match = filterMatcher(filter, cwd);

    return hasTestNameFilter || !files.some(match);
  });
};

/** Whether every positional filter in `bunArgs` targets a `*.tear.ts` file directly. */
export const onlyTearTargets = (bunArgs: ReadonlyArray<string>): boolean => {
  const { filters, hasTestNameFilter } = parseBunArgsForTear(bunArgs);

  return (
    !hasTestNameFilter && filters.length > 0 && filters.every((f) => TEAR_FILE.test(toPosix(f)))
  );
};

const hasFlag = (args: ReadonlyArray<string>, names: ReadonlyArray<string>): boolean =>
  args.some((arg) => names.some((name) => arg === name || arg.startsWith(`${name}=`)));

export interface BuildTearArgsOptions {
  readonly runs: number;
  readonly seed?: string | null;
  readonly jobs?: number | null;
  readonly extraFlags?: ReadonlyArray<string>;
}

/** Builds the `tear test …` argument vector without duplicating caller-supplied flags. */
export const buildTearArgs = (
  files: ReadonlyArray<string>,
  { runs, seed = null, jobs = null, extraFlags = [] }: BuildTearArgsOptions
): ReadonlyArray<string> => {
  const replayOrShrink = hasFlag(extraFlags, ["--replay", "--shrink"]);
  const json = hasFlag(extraFlags, ["--json"]);
  const out: Array<string> = ["test", ...files];

  if (!replayOrShrink && !hasFlag(extraFlags, ["--runs"])) out.push("--runs", String(runs));

  if (!replayOrShrink && seed !== null && !hasFlag(extraFlags, ["--seed", "--seeds"])) {
    out.push("--seed", seed);
  }

  if (jobs !== null && jobs > 0 && !hasFlag(extraFlags, ["--jobs"])) {
    out.push("--jobs", String(jobs));
  }

  if (!json && !hasFlag(extraFlags, ["--progress"])) out.push("--progress");

  return [...out, ...extraFlags];
};

export interface ParsedCliArgs {
  readonly targets: ReadonlyArray<string>;
  readonly tearFlags: ReadonlyArray<string>;
}

/** Splits `bun run test:tear` CLI arguments into target paths and forwarded `tear test` flags. */
export const parseCliArgs = (args: ReadonlyArray<string>): ParsedCliArgs => {
  const targets: Array<string> = [];
  const tearFlags: Array<string> = [];

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;

    if (!arg.startsWith("-")) {
      targets.push(arg);
      continue;
    }

    tearFlags.push(arg);
    const { flag, value: inline } = readInlineFlag(arg);

    if (inline !== undefined) continue;
    const next = args[i + 1];

    if (TEAR_VALUE_FLAGS.has(flag) && next !== undefined) {
      tearFlags.push(next);
      i += 1;
    } else if (flag === "--concurrency" && next !== undefined && DIGITS.test(next)) {
      tearFlags.push(next);
      i += 1;
    }
  }

  return { targets, tearFlags };
};

const isolatedEnv = (base: Readonly<Record<string, string | undefined>>, root: string) => {
  const { POLARIS_HOST_SOCKET: _socket, POLARIS_SESSION_ID: _session, ...rest } = base;
  const win = process.platform === "win32" ? { TEMP: root, TMP: root } : {};

  return {
    ...rest,
    ...win,
    TMPDIR: root,
    POLARIS_HOME: join(root, "polaris-home"),
  };
};

const cleanupTempRoot = (root: string): void => {
  try {
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  } catch (cause) {
    if (process.platform !== "win32") throw cause;
    console.warn(`left the tear run's temp root ${root}: ${String(cause)}`);
  }
};

export interface TearPass {
  readonly schedule: string | null;
  readonly files: ReadonlyArray<string>;
}

/** Plans the plain pass plus one scheduled pass per strategy requested by `files`. */
export const planTearPasses = (
  cwd: string,
  files: ReadonlyArray<string>,
  extraFlags: ReadonlyArray<string> = [],
  readSource: (absPath: string) => string = (path) => readFileSync(path, "utf8")
): ReadonlyArray<TearPass> => {
  if (files.length === 0) return [];

  if (hasFlag(extraFlags, ["--schedule", "--replay", "--shrink", "--json"])) {
    return [{ schedule: null, files }];
  }

  const bySchedule = new Map<string, Array<string>>();

  for (const file of files) {
    const abs = isAbsolute(file) ? file : join(cwd, file);
    const schedules = existsSync(abs) ? schedulesForSource(readSource(abs)) : [];

    for (const schedule of schedules) {
      const list = bySchedule.get(schedule) ?? [];

      list.push(file);
      bySchedule.set(schedule, list);
    }
  }

  return [
    { schedule: null, files },
    ...[...bySchedule.entries()].map(([schedule, scheduledFiles]) => ({
      schedule,
      files: scheduledFiles,
    })),
  ];
};

export interface RunTearOptions {
  readonly cwd: string;
  readonly files: ReadonlyArray<string>;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly jobs?: number | null;
  readonly extraFlags?: ReadonlyArray<string>;
  readonly stallSeconds?: number;
}

interface PassResult {
  readonly code: number;
  readonly stalled: boolean;
}

const runTearPass = async (options: RunTearOptions, pass: TearPass): Promise<PassResult> => {
  const runs = parseTearRuns(options.env);
  const seed = parseTearSeed(options.env);

  const extraFlags = [
    ...(options.extraFlags ?? []),
    ...(pass.schedule === null ? [] : ["--schedule", pass.schedule]),
  ];

  const args = buildTearArgs(pass.files, {
    runs,
    seed,
    jobs: options.jobs ?? null,
    extraFlags,
  });

  const bin = resolveTearBinaryPath({ env: options.env });
  const tempRoot = mkdtempSync(join(tmpdir(), "polaris-tear-run-"));
  const stallSeconds = options.stallSeconds ?? Number(options.env.POLARIS_TEST_STALL_S ?? 300);
  const showProgress = Boolean(process.stderr.isTTY);

  mkdirSync(join(tempRoot, "polaris-home"), { recursive: true });

  const child = spawn(bin, [...args], {
    cwd: options.cwd,
    env: isolatedEnv(options.env, tempRoot),
    detached: process.platform !== "win32",
    stdio: ["inherit", "pipe", "pipe"],
  });

  const onSigInt = () => {
    killProcessTree(child, "SIGINT");
    process.exit(130);
  };

  const onSigTerm = () => {
    killProcessTree(child, "SIGTERM");
    process.exit(143);
  };

  process.on("SIGINT", onSigInt);
  process.on("SIGTERM", onSigTerm);

  let stalled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      stalled = true;
      console.error(
        `\ntear test stalled: no output for ${stallSeconds}s, in ${pass.files.join(", ")}`
      );
      killProcessTree(child, "SIGKILL");
    }, stallSeconds * 1000);
  };

  const follow = (stream: NodeJS.ReadableStream, write: (line: string) => void) =>
    createInterface({ input: stream }).on("line", (line) => {
      arm();

      if (!showProgress && PROGRESS_LINE.test(line)) return;
      write(line);
    });

  // A replayed token is already committed, or being looked at by hand.
  const exploring = !hasFlag(extraFlags, ["--replay", "--shrink"]);

  follow(child.stdout, (line) => {
    console.log(line);
    const entry = exploring ? regressionEntryIn(options.cwd, line) : null;

    if (entry !== null) console.log(entry);
  });
  follow(child.stderr, (line) => console.error(line));
  arm();

  try {
    const code = await new Promise<number>((resolveExit) =>
      child.on("exit", (exitCode, signal) => resolveExit(exitCode ?? (signal ? 1 : 0)))
    );

    return { code: stalled ? 1 : code, stalled };
  } finally {
    clearTimeout(timer);
    process.off("SIGINT", onSigInt);
    process.off("SIGTERM", onSigTerm);
    cleanupTempRoot(tempRoot);
  }
};

/** Flags whose run isn't the plain exploration that committed finds come before. */
const NO_REGRESSIONS = ["--replay", "--shrink", "--json", "--plant-bug", "--bug-name", "--fixed"];

const replayRegression = async (
  { extraFlags: _explored, ...options }: RunTearOptions,
  { file, token, issue }: TearRegression
): Promise<PassResult> => {
  console.log(`==> tear regression ${issue} (${file})`);

  const result = await runTearPass(
    { ...options, extraFlags: ["--replay", token] },
    { schedule: null, files: [file] }
  );

  if (result.code !== 0)
    console.error(
      `tear regression ${issue} failed: ${file} --replay ${token}. If the token is stale, find the bug again with its fix undone and commit the token that run prints, or delete the entry if another test covers it.`
    );

  return result;
};

const replayRegressions = async (options: RunTearOptions): Promise<PassResult> => {
  if (hasFlag(options.extraFlags ?? [], NO_REGRESSIONS)) return { code: 0, stalled: false };

  let code = 0;

  for (const regression of readTearRegressions(options.cwd, options.files)) {
    const result = await replayRegression(options, regression);

    if (result.stalled) return result;

    if (code === 0) code = result.code;
  }

  return { code, stalled: false };
};

/**
 * Runs `tear test` in `cwd` (committed regressions, then plain plus any scheduled passes) under a
 * stall watchdog and isolated `POLARIS_HOME`.
 */
export const runTear = async (options: RunTearOptions): Promise<number> => {
  const passes = planTearPasses(options.cwd, options.files, options.extraFlags ?? []);

  if (passes.length === 0) return 0;

  const replayed = await replayRegressions(options);

  if (replayed.stalled) return 1;

  let status = replayed.code;

  for (const pass of passes) {
    if (pass.schedule !== null) {
      const noun = pass.files.length === 1 ? "model test" : "model tests";
      console.log(`==> tear --schedule ${pass.schedule} (${pass.files.length} ${noun})`);
    }

    const result = await runTearPass(options, pass);

    if (result.stalled) return 1;

    if (result.code !== 0 && status === 0) status = result.code;
  }

  return status;
};

const StringList = Schema.Array(Schema.String);

const RootPackage = Schema.Struct({
  workspaces: Schema.optional(
    Schema.Union([StringList, Schema.Struct({ packages: Schema.optional(StringList) })])
  ),
});

const decodeRootPackage = Schema.decodeUnknownSync(Schema.fromJsonString(RootPackage));

const workspacePatterns = Match.type<NonNullable<typeof RootPackage.Type.workspaces>>().pipe(
  Match.when(Schema.is(StringList), (patterns): ReadonlyArray<string> => patterns),
  Match.orElse((workspaces) => workspaces.packages ?? [])
);

const workspaceDirs = (root = ROOT): ReadonlyArray<string> => {
  const pkg = decodeRootPackage(readFileSync(join(root, "package.json"), "utf8"));
  const patterns = pkg.workspaces === undefined ? [] : workspacePatterns(pkg.workspaces);

  return patterns
    .flatMap((pattern) => {
      if (!pattern.endsWith("/*")) return [join(root, pattern)];
      const parent = join(root, pattern.slice(0, -2));

      if (!existsSync(parent)) return [];

      return readdirSync(parent)
        .map((name) => join(parent, name))
        .filter((dir) => existsSync(join(dir, "package.json")));
    })
    .toSorted((a, b) => (a < b ? -1 : a > b ? 1 : 0));
};

const ownerWorkspace = (absFile: string, workspaces: ReadonlyArray<string>): string => {
  const matches = workspaces.filter((dir) => absFile === dir || absFile.startsWith(`${dir}${sep}`));

  return matches.toSorted((a, b) => b.length - a.length)[0] ?? ROOT;
};

const expandTarget = (target: string): ReadonlyArray<string> => {
  const abs = isAbsolute(target) ? target : resolve(process.cwd(), target);

  if (!existsSync(abs)) throw new Error(`Tear target not found: ${target}`);

  if (!statSync(abs).isDirectory()) return [abs];

  return discoverTearFiles(abs).map((rel) => join(abs, rel));
};

const groupByWorkspace = (
  targets: ReadonlyArray<string>,
  workspaces: ReadonlyArray<string>
): ReadonlyMap<string, ReadonlyArray<string>> => {
  const grouped = new Map<string, Array<string>>();

  if (targets.length === 0) {
    for (const dir of workspaces) {
      const files = discoverTearFiles(dir);

      if (files.length > 0) grouped.set(dir, [...files]);
    }

    return grouped;
  }

  for (const fileAbs of targets.flatMap(expandTarget)) {
    const ws = ownerWorkspace(fileAbs, workspaces);
    const rel = relative(ws, fileAbs).split(sep).join("/");
    const list = grouped.get(ws) ?? [];

    if (!list.includes(rel)) list.push(rel);
    grouped.set(ws, list);
  }

  return grouped;
};

const main = async (argv: ReadonlyArray<string>): Promise<number> => {
  const { targets, tearFlags } = parseCliArgs(argv);
  const grouped = groupByWorkspace(targets, workspaceDirs());

  if (grouped.size === 0) {
    console.log("No *.tear.ts model tests found.");

    return 0;
  }

  const json = hasFlag(tearFlags, ["--json"]);
  let status = 0;

  for (const [dir, files] of grouped) {
    if (!json) {
      const label = relative(ROOT, dir) || ".";
      const noun = files.length === 1 ? "model test" : "model tests";
      console.log(`==> ${label} (${files.length} ${noun})`);
    }

    const code = await runTear({ cwd: dir, files, env: process.env, extraFlags: tearFlags });

    if (code !== 0 && status === 0) status = code;
  }

  return status;
};

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
