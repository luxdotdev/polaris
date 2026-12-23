#!/usr/bin/env bun
/**
 * Fails when a test file is selected by no lane: a fast or slow file (and a `*.tear.ts` model) by no
 * command in `ci.yml`, or a nightly file by none in `nightly.yml`. The commands are read from the
 * workflows and the packages' `test` scripts, so a narrowed path or filter shows up here.
 *
 *   bun tooling/ci/lanes.ts
 */
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Predicate, Schema } from "effect";
import { filterMatcher, parseBunArgsForTear } from "../test/tear.ts";
import {
  includesFast,
  includesSlow,
  NIGHTLY_FILE,
  parseTier,
  SLOW_FILE,
  type Tier,
} from "../test/tier.ts";

const WATCHDOG = "tooling/test/watchdog.ts";

/** The names `bun test` collects, and Tear's models. */
const TEST_FILE = /(?:\.test|_test|\.spec|_spec)\.[cm]?[jt]sx?$/;

const TEAR_FILE = /\.tear\.ts$/;

interface Lane {
  /** The directory its paths are relative to, from the repository root; empty for the root. */
  readonly dir: string;
  readonly tier: Tier;
  readonly filters: ReadonlyArray<string>;
  readonly models: boolean;
}

interface Workspace {
  readonly name: string;
  readonly dir: string;
  readonly test: string | undefined;
}

const Manifest = Schema.fromJsonString(
  Schema.Struct({
    name: Schema.String,
    scripts: Schema.optional(Schema.Record(Schema.String, Schema.String)),
    workspaces: Schema.optional(Schema.Array(Schema.String)),
  })
);

const Workflow = Schema.Struct({
  jobs: Schema.Record(
    Schema.String,
    Schema.Struct({
      strategy: Schema.optional(Schema.Struct({ matrix: Schema.optional(Schema.Json) })),
      steps: Schema.Array(
        Schema.Struct({
          run: Schema.optional(Schema.String),
          "working-directory": Schema.optional(Schema.String),
        })
      ),
    })
  ),
});

const manifest = (path: string) =>
  Schema.decodeUnknownSync(Manifest)(readFileSync(join(path, "package.json"), "utf8"));

const workspacesOf = (root: string): ReadonlyArray<Workspace> =>
  (manifest(root).workspaces ?? []).flatMap((pattern) =>
    [...new Bun.Glob(`${pattern}/package.json`).scanSync(root)].map((path) => {
      const dir = path.replaceAll("\\", "/").replace(/\/package\.json$/, "");
      const { name, scripts } = manifest(join(root, dir));

      return { name, dir, test: scripts?.test };
    })
  );

/** Every `run` string inside a matrix, which a job's step expands. */
const matrixRuns = (matrix: Schema.Json | undefined): ReadonlyArray<string> => {
  const runs: Array<string> = [];

  JSON.stringify(matrix, (key, value: Schema.Json) => {
    if (key === "run" && Predicate.isString(value)) runs.push(value);

    return value;
  });

  return runs;
};

const words = (command: string) => command.trim().split(/\s+/);

const laneOf = (dir: string, args: ReadonlyArray<string>): Lane => {
  const { tier, rest } = parseTier(args);

  return {
    dir,
    tier,
    filters: parseBunArgsForTear(rest).filters,
    models: includesSlow(tier) && !rest.includes("--bun-only"),
  };
};

/** The lane of `bun <…>/watchdog.ts …` run in `dir`; none for any other command. */
const watchdogLane = (root: string, dir: string, command: string): ReadonlyArray<Lane> => {
  const [bun, script, ...args] = words(command);

  if (bun !== "bun" || !script?.endsWith("watchdog.ts")) return [];

  if (resolve(root, dir, script) !== join(root, WATCHDOG)) return [];

  return [laneOf(dir, args)];
};

/** A package's `test` script with a caller's arguments after it, as `bun run` and Turborepo run it. */
const scriptLanes = (
  root: string,
  { dir, test }: Workspace,
  extra: ReadonlyArray<string>
): ReadonlyArray<Lane> =>
  (test ?? "")
    .split("&&")
    .flatMap((command) => watchdogLane(root, dir, [command.trim(), ...extra].join(" ")));

const FILTER = /^--filter=(!?)(@[\w-]+\/[\w-]+)$/;

/** The packages `--filter=<name>` and `--filter=!<name>` leave; any other form is refused. */
const filtered = (all: ReadonlyArray<Workspace>, args: ReadonlyArray<string>) => {
  const kept = new Set<string>();
  const dropped = new Set<string>();

  for (const arg of args.filter((each) => each.startsWith("--filter"))) {
    const match = FILTER.exec(arg);

    if (match?.[2] === undefined) throw new Error(`lanes.ts cannot read the turbo filter ${arg}`);
    (match[1] === "!" ? dropped : kept).add(match[2]);
  }

  return all.filter(({ name }) => (kept.size === 0 || kept.has(name)) && !dropped.has(name));
};

const commandLanes = (
  root: string,
  all: ReadonlyArray<Workspace>,
  dir: string,
  line: string
): ReadonlyArray<Lane> => {
  const args = words(line);
  const cut = args.indexOf("--");
  const own = cut < 0 ? args : args.slice(0, cut);
  const passed = cut < 0 ? [] : args.slice(cut + 1);

  // Quarantined runs report and gate nothing.
  if (passed.includes("--quarantined")) return [];

  if (own.slice(0, 4).join(" ") === "bunx turbo run test")
    return filtered(all, own).flatMap((workspace) => scriptLanes(root, workspace, passed));

  if (own.slice(0, 3).join(" ") === "bun run test")
    return all
      .filter((workspace) => workspace.dir === dir)
      .flatMap((workspace) => scriptLanes(root, workspace, own.slice(3)));

  // A list read from a file in PowerShell runs a few of the same files again on Windows.
  return line.includes("@(") ? [] : watchdogLane(root, dir, line);
};

const lanesOf = (root: string, all: ReadonlyArray<Workspace>, file: string) => {
  const { jobs } = Schema.decodeUnknownSync(Workflow)(
    Bun.YAML.parse(readFileSync(join(root, ".github/workflows", file), "utf8"))
  );

  return Object.values(jobs).flatMap(({ steps, strategy }) => [
    ...matrixRuns(strategy?.matrix).flatMap((line) => commandLanes(root, all, "", line)),
    ...steps.flatMap((step) =>
      (step.run ?? "")
        .split("\n")
        .flatMap((line) => commandLanes(root, all, step["working-directory"] ?? "", line.trim()))
    ),
  ]);
};

const inTier = ({ tier, models }: Lane, file: string) => {
  if (TEAR_FILE.test(file)) return models;

  if (NIGHTLY_FILE.test(file)) return tier === "nightly";

  return SLOW_FILE.test(file) ? includesSlow(tier) : includesFast(tier);
};

const selects = (root: string, lane: Lane, file: string) => {
  const prefix = lane.dir === "" ? "" : `${lane.dir}/`;

  if (!file.startsWith(prefix) || !inTier(lane, file)) return false;
  const cwd = join(root, lane.dir);
  const inside = file.slice(prefix.length);

  return (
    lane.filters.length === 0 ||
    // The watchdog's reading of `./path`: that file or directory exactly.
    lane.filters.some((f) => filterMatcher(/^\.[/\\]/.test(f) ? resolve(cwd, f) : f, cwd)(inside))
  );
};

/** The test files, of those given, that no lane selects. */
export const filesWithoutLane = (
  root: string,
  files: ReadonlyArray<string>
): ReadonlyArray<string> => {
  const all = workspacesOf(root);
  const required = lanesOf(root, all, "ci.yml");
  const nightly = lanesOf(root, all, "nightly.yml").filter(({ tier }) => tier === "nightly");

  return files
    .filter((file) => TEST_FILE.test(file) || TEAR_FILE.test(file))
    .filter((file) => {
      const lanes = NIGHTLY_FILE.test(file) ? nightly : required;

      return !lanes.some((lane) => selects(root, lane, file));
    });
};

const repositoryFiles = (root: string): ReadonlyArray<string> => {
  const args = ["ls-files", "-z", "--cached", "--others", "--exclude-standard"];
  const { success, stdout, stderr } = Bun.spawnSync(["git", ...args], { cwd: root });

  if (!success) throw new Error(stderr.toString());

  return stdout
    .toString()
    .split("\0")
    .filter((file) => file !== "" && existsSync(join(root, file)));
};

if (import.meta.main) {
  const root = resolve(import.meta.dir, "../..");
  const missing = filesWithoutLane(root, repositoryFiles(root));

  if (missing.length > 0) {
    console.error(
      `No lane runs these test files:\n${missing.map((file) => `  ${file}`).join("\n")}`
    );
    console.error(
      "Add each to its package's test script, or to a workflow (CONTRIBUTING.md, Checks)."
    );
    process.exitCode = 1;
  }
}
