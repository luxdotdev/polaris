import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildTearArgs,
  DEFAULT_TEAR_RUNS,
  discoverTearFiles,
  onlyTearTargets,
  parseBunArgsForTear,
  parseCliArgs,
  parseTearRuns,
  parseTearSeed,
  selectTearFiles,
} from "./tear.ts";

describe("Tear model-test selection and CLI arguments", () => {
  test("discoverTearFiles finds *.tear.ts recursively, sorted, and skips build and dependency dirs", () => {
    const dir = mkdtempSync(join(tmpdir(), "tear-discover-"));

    try {
      for (const rel of [
        "src/z.tear.ts",
        "src/a/one.tear.ts",
        "src/a/one.test.ts",
        "node_modules/pkg/ignored.tear.ts",
        "dist/ignored.tear.ts",
        ".tear-failures/ignored.tear.ts",
      ]) {
        const full = join(dir, rel);
        mkdirSync(join(full, ".."), { recursive: true });
        writeFileSync(full, "");
      }

      expect(discoverTearFiles(dir)).toEqual(["src/a/one.tear.ts", "src/z.tear.ts"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("parseBunArgsForTear distinguishes value-taking flags from positional path filters", () => {
    const parsed = parseBunArgsForTear([
      "--timeout",
      "120000",
      "--shard=2/3",
      "--parallel",
      "4",
      "--pass-with-no-tests",
      "src/engine",
    ]);

    expect(parsed).toEqual({
      filters: ["src/engine"],
      shard: { index: 2, total: 3 },
      jobs: 4,
      hasTestNameFilter: false,
    });
  });

  test("selectTearFiles respects path filters, shards without duplication, and skips on -t", () => {
    const files = ["a.tear.ts", "b.tear.ts", "sub/c.tear.ts", "sub/d.tear.ts"];

    expect(selectTearFiles(files, [])).toEqual(files);
    expect(selectTearFiles(files, ["sub"])).toEqual(["sub/c.tear.ts", "sub/d.tear.ts"]);
    expect(selectTearFiles(files, ["./a.tear.ts"])).toEqual(["a.tear.ts"]);
    expect(selectTearFiles(files, ["src/other.test.ts"])).toEqual([]);
    expect(selectTearFiles(files, ["-t", "specific bun test"])).toEqual([]);
    expect(selectTearFiles(files, ["--test-name-pattern=foo"])).toEqual([]);

    const shard1 = selectTearFiles(files, ["--shard=1/2"]);
    const shard2 = selectTearFiles(files, ["--shard=2/2"]);

    expect(shard1).toEqual(["a.tear.ts", "sub/c.tear.ts"]);
    expect(shard2).toEqual(["b.tear.ts", "sub/d.tear.ts"]);
  });

  test("onlyTearTargets is true only when every positional filter is a *.tear.ts file", () => {
    expect(onlyTearTargets(["src/a.tear.ts"])).toBe(true);
    expect(onlyTearTargets(["--pass-with-no-tests", "src/a.tear.ts", "src/b.tear.ts"])).toBe(true);
    expect(onlyTearTargets(["src/a.tear.ts", "src/b.test.ts"])).toBe(false);
    expect(onlyTearTargets(["src/prediction"])).toBe(false);
    expect(onlyTearTargets([])).toBe(false);
  });

  test("parseTearRuns and parseTearSeed read defaults and reject invalid values", () => {
    expect(parseTearRuns({})).toBe(DEFAULT_TEAR_RUNS);
    expect(parseTearRuns({ POLARIS_TEAR_RUNS: "50" })).toBe(50);
    expect(() => parseTearRuns({ POLARIS_TEAR_RUNS: "0" })).toThrow(/POLARIS_TEAR_RUNS/);
    expect(() => parseTearRuns({ POLARIS_TEAR_RUNS: "abc" })).toThrow(/POLARIS_TEAR_RUNS/);

    expect(parseTearSeed({})).toBeNull();
    expect(parseTearSeed({ POLARIS_TEAR_SEED: "42" })).toBe("42");
    expect(() => parseTearSeed({ POLARIS_TEAR_SEED: "-1" })).toThrow(/POLARIS_TEAR_SEED/);
  });

  test("buildTearArgs avoids conflicting flags on --replay, --runs and --json", () => {
    expect(buildTearArgs(["a.tear.ts"], { runs: 200, seed: "7", jobs: 2 })).toEqual([
      "test",
      "a.tear.ts",
      "--runs",
      "200",
      "--seed",
      "7",
      "--jobs",
      "2",
      "--progress",
    ]);

    expect(buildTearArgs(["a.tear.ts"], { runs: 200, extraFlags: ["--runs", "50"] })).toEqual([
      "test",
      "a.tear.ts",
      "--progress",
      "--runs",
      "50",
    ]);

    expect(
      buildTearArgs(["a.tear.ts"], {
        runs: 200,
        seed: "7",
        extraFlags: ["--replay", "tpbt1_abc", "--json"],
      })
    ).toEqual(["test", "a.tear.ts", "--replay", "tpbt1_abc", "--json"]);
  });

  test("parseCliArgs separates target paths from forwarded tear flags and their values", () => {
    expect(
      parseCliArgs([
        "packages/client",
        "--runs",
        "50",
        "--concurrency",
        "1",
        "--masks=run",
        "--plant-bug",
      ])
    ).toEqual({
      targets: ["packages/client"],
      tearFlags: ["--runs", "50", "--concurrency", "1", "--masks=run", "--plant-bug"],
    });

    expect(parseCliArgs(["--concurrency", "packages/client"])).toEqual({
      targets: ["packages/client"],
      tearFlags: ["--concurrency"],
    });
  });
});
