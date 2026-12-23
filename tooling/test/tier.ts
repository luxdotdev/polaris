/**
 * Test tiers. `*.slow.test.ts` (or `.tsx`) and Tear model tests (`*.tear.ts`, ADR 0143) are
 * slow-tier: a real Daemon process, real network or SSH, heavy real git, model-based or property
 * runs, Quint, or over 2 s. `*.nightly.test.ts` (or `.tsx`) is opt-in. Other tests are
 * fast-tier and have a 2 s budget. `all` includes fast and slow, not nightly.
 */

import { readdirSync } from "node:fs";
import { join } from "node:path";

export type Tier = "fast" | "slow" | "nightly" | "all";

const TIER_FLAG = /^--tier=(.*)$/;

const TIERS: ReadonlyArray<Tier> = ["fast", "slow", "nightly", "all"];

export const includesSlow = (tier: Tier) => tier === "slow" || tier === "all";

export const includesFast = (tier: Tier) => tier === "fast" || tier === "all";

const isTier = (value: string): value is Tier => TIERS.some((tier) => tier === value);

/** A slow-tier file's name, as bun reports it in `--timings`. */
export const SLOW_FILE = /\.slow\.test\.[cm]?[jt]sx?$/;

export const NIGHTLY_FILE = /\.nightly\.test\.(?:[jt]sx?|[cm][jt]s)$/;

/** The fast-tier budget per file. */
export const FILE_BUDGET_MS = 2000;

export interface TieredArgs {
  readonly tier: Tier;
  /** The args without `--tier`. */
  readonly rest: ReadonlyArray<string>;
}

/** Takes `--tier=…` out of the args; `all` when absent. */
export const parseTier = (args: ReadonlyArray<string>): TieredArgs => {
  let tier: Tier = "all";
  const rest: Array<string> = [];

  for (const arg of args) {
    const value = TIER_FLAG.exec(arg)?.[1];

    if (value === undefined) {
      rest.push(arg);
      continue;
    }

    if (!isTier(value)) throw new Error(`--tier must be fast, slow, nightly or all: "${value}"`);
    tier = value;
  }

  return { tier, rest };
};

const ignore = (pattern: string) => `--path-ignore-patterns=${pattern}`;

/**
 * Ignores every test file whose name before `.test.` doesn't end in `.slow`, one character
 * at a time, since bun's globs have no negated groups.
 */
const NOT_SLOW = [
  "**/*[!w].test.*",
  "**/*[!o]w.test.*",
  "**/*[!l]ow.test.*",
  "**/*[!s]low.test.*",
  "**/*[!.]slow.test.*",
  "**/w.test.*",
  "**/ow.test.*",
  "**/low.test.*",
  "**/slow.test.*",
];

const TEST_EXTENSION = "{js,jsx,ts,tsx,cjs,mjs,cts,mts}";

// Bun's ignore globs have no negated groups. Exclude shorter stems and the first differing letter.
const notNightly = ".nightly".split("").flatMap((char, i) => {
  const tail = ".nightly".slice(i + 1);

  return [`**/*[!${char}]${tail}.test.${TEST_EXTENSION}`, `**/${tail}.test.${TEST_EXTENSION}`];
});

const OTHER_TEST_NAMES = `**/*{_test,.spec,_spec}.${TEST_EXTENSION}`;

const NIGHTLY_ONLY = [...notNightly, OTHER_TEST_NAMES].map(ignore);

const IGNORE_NIGHTLY = ignore(`**/*.nightly.test.${TEST_EXTENSION}`);

/** The `bun test` flags that keep a run to its tier, alongside any path filters given. */
export const tierFlags = (tier: Tier): ReadonlyArray<string> => {
  if (tier === "nightly") return NIGHTLY_ONLY;

  if (tier === "fast") return [IGNORE_NIGHTLY, ignore("**/*.slow.test.*")];

  if (tier === "slow") return [IGNORE_NIGHTLY, ...[...NOT_SLOW, OTHER_TEST_NAMES].map(ignore)];

  return [IGNORE_NIGHTLY];
};

/** Counts the nightly files in the selected path scope before sharding. */
export const countNightlyFiles = (cwd: string, matches: (file: string) => boolean): number => {
  const visit = (dir: string, prefix: string): number => {
    let count = 0;

    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = `${prefix}${entry.name}`;

      if (entry.isDirectory() && !entry.name.startsWith(".") && entry.name !== "node_modules") {
        count += visit(join(dir, entry.name), `${path}/`);
      } else if (entry.isFile() && NIGHTLY_FILE.test(entry.name) && matches(path)) {
        count++;
      }
    }

    return count;
  };

  return visit(cwd, "");
};

/** Fast-tier files over the budget, the slowest first, from a `--timings` file's durations. */
export const overBudget = (
  files: Readonly<Record<string, number>>
): ReadonlyArray<readonly [string, number]> =>
  Object.entries(files)
    .filter(
      ([file, ms]) => !SLOW_FILE.test(file) && !NIGHTLY_FILE.test(file) && ms > FILE_BUDGET_MS
    )
    .toSorted(([, a], [, b]) => b - a);
