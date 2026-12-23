import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  buildTearArgs,
  DEFAULT_TEAR_RUNS,
  discoverTearFiles,
  onlyTearTargets,
  parseBunArgsForTear,
  parseCliArgs,
  parseTearRuns,
  parseTearSeed,
  planTearPasses,
  schedulesForSource,
  selectTearFiles,
  unmatchedTearTargets,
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

  /** A package dir holding `src/a`, `src/sub/b` and a decoy `nested/src/a` model, plus a symlink to it. */
  const withPackage = (body: (pkg: { dir: string; link: string; files: string[] }) => void) => {
    const root = mkdtempSync(join(tmpdir(), "polaris-tear-select-"));
    const dir = join(root, "pkg");
    const files = ["nested/src/a.tear.ts", "src/a.tear.ts", "src/sub/b.tear.ts"];

    for (const file of files) {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      writeFileSync(join(dir, file), "");
    }

    mkdirSync(join(root, "other", "src"), { recursive: true });
    writeFileSync(join(root, "other", "src", "a.tear.ts"), "");
    symlinkSync(dir, join(root, "link"));

    try {
      body({ dir, link: join(root, "link"), files });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  };

  test("selectTearFiles matches an absolute path to exactly that file or directory", () => {
    withPackage(({ dir, link, files }) => {
      expect(selectTearFiles(files, [join(dir, "src/a.tear.ts")], dir)).toEqual(["src/a.tear.ts"]);
      expect(selectTearFiles(files, [join(dir, "src/sub")], dir)).toEqual(["src/sub/b.tear.ts"]);
      expect(selectTearFiles(files, [dir], dir)).toEqual(files);
      // Both sides are canonicalized, as macOS's /var and /private/var are.
      expect(selectTearFiles(files, [join(dir, "src/a.tear.ts")], link)).toEqual(["src/a.tear.ts"]);
      expect(selectTearFiles(files, [join(link, "src/a.tear.ts")], dir)).toEqual(["src/a.tear.ts"]);
    });
  });

  test("selectTearFiles keeps the relative substring shorthand", () => {
    withPackage(({ dir, files }) => {
      expect(selectTearFiles(files, ["src/a.tear.ts"], dir)).toEqual([
        "nested/src/a.tear.ts",
        "src/a.tear.ts",
      ]);
      expect(selectTearFiles(files, ["./src/sub/b.tear.ts"], dir)).toEqual(["src/sub/b.tear.ts"]);
    });
  });

  test("unmatchedTearTargets names a selected *.tear.ts that would run no model test", () => {
    withPackage(({ dir, files }) => {
      expect(
        unmatchedTearTargets(files, [join(dir, "src/a.tear.ts"), "src/sub/b.tear.ts"], dir)
      ).toEqual([]);
      expect(unmatchedTearTargets(files, ["--shard=2/2", "src/a.tear.ts"], dir)).toEqual([]);
      expect(unmatchedTearTargets(files, ["src/x.test.ts", "src"], dir)).toEqual([]);
      expect(unmatchedTearTargets(files, ["src/missing.tear.ts"], dir)).toEqual([
        "src/missing.tear.ts",
      ]);
      const missing = join(dir, "src/missing.tear.ts");
      expect(unmatchedTearTargets(files, [missing], dir)).toEqual([missing]);
      const outside = join(dir, "..", "other", "src", "a.tear.ts");
      expect(unmatchedTearTargets(files, [outside], dir)).toEqual([outside]);
      expect(unmatchedTearTargets(files, ["-t", "x", "src/a.tear.ts"], dir)).toEqual([
        "src/a.tear.ts",
      ]);
    });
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

  test("schedulesForSource detects host schedulers, ignores comments, and honors tear-schedules directives", () => {
    expect(schedulesForSource("const h = host({ open: () => ({}), act: () => 0 });")).toEqual([]);
    expect(
      schedulesForSource("const h = host({ open: () => ({}), scheduler: (app) => app.sched });")
    ).toEqual(["random"]);
    expect(
      schedulesForSource("const h = host({ open: () => ({}), scheduler(app) { return app.s; } });")
    ).toEqual(["random"]);
    expect(
      schedulesForSource(
        "// scheduler: commented out\n/* scheduler(app) {} */\nconst h = host({ open: () => ({}) });"
      )
    ).toEqual([]);
    expect(
      schedulesForSource(
        "// tear-schedules: pct, random, pct\nconst h = host({ open: () => ({}) });"
      )
    ).toEqual(["pct", "random"]);
    expect(
      schedulesForSource("// tear-schedules: none\nconst h = host({ scheduler: (a) => a.s });")
    ).toEqual([]);
  });

  test.each([
    ["shorthand", "const scheduler = (a) => a.s;\nconst h = host({ open, scheduler });"],
    ["shorthand last", "const h = host<A, B>({ open: () => ({}), scheduler\n});"],
    ["async method", "const h = host({ async scheduler(app) { return app.s; } });"],
    [
      "after a nested object",
      'const h = host({ open: () => ({ a: { b: "}" } }), scheduler: (a) => a.s });',
    ],
    ["after a template", "const h = host({ name: `x ${`}`}`, scheduler: (a) => a.s });"],
  ])("schedulesForSource adds a random pass for a host scheduler hook (%s)", (_, source) => {
    expect(schedulesForSource(source)).toEqual(["random"]);
  });

  test.each([
    ["a double-quoted key", 'const h = host({ open, "scheduler": (a) => a.s });'],
    ["a single-quoted method", "const h = host({ 'scheduler'(a) { return a.s; } });"],
    ["a computed literal key", 'const h = host({ ["scheduler"]: (a) => a.s });'],
    [
      "a directive inside a template string",
      "const doc = `\n// tear-schedules: none\n`;\nconst h = host({ scheduler: (a) => a.s });",
    ],
  ])("schedulesForSource adds a random pass for %s", (_, source) => {
    expect(schedulesForSource(source)).toEqual(["random"]);
  });

  test.each([
    ["a type member", "interface App { readonly scheduler: Sched }\nconst h = host({ open });"],
    ["a local binding", "const scheduler: Scheduler = make();\nconst h = host({ open });"],
    ["a nested key", "const h = host({ open: () => ({ scheduler: s }) });"],
    ["a string", 'const h = host({ name: "scheduler: random", open });'],
    ["a regex", "const h = host({ open, check: /scheduler: x/ });"],
    ["another call", "const o = other({ scheduler: (a) => a.s });\nconst h = host({ open });"],
  ])("schedulesForSource ignores a scheduler key outside host options (%s)", (_, source) => {
    expect(schedulesForSource(source)).toEqual([]);
  });

  test("planTearPasses adds scheduled passes per strategy and defers to explicit --schedule/--replay/--json", () => {
    const dir = mkdtempSync(join(tmpdir(), "tear-passes-"));

    try {
      writeFileSync(join(dir, "plain.tear.ts"), "export default host({ open: () => ({}) });\n");
      writeFileSync(
        join(dir, "sched.tear.ts"),
        "export default host({ scheduler: (app) => app.sched });\n"
      );
      writeFileSync(
        join(dir, "custom.tear.ts"),
        "// tear-schedules: pct, random\nexport default host({ open: () => ({}) });\n"
      );

      const files = ["custom.tear.ts", "plain.tear.ts", "sched.tear.ts"];

      expect(planTearPasses(dir, files)).toEqual([
        { schedule: null, files },
        { schedule: "pct", files: ["custom.tear.ts"] },
        { schedule: "random", files: ["custom.tear.ts", "sched.tear.ts"] },
      ]);

      expect(planTearPasses(dir, files, ["--schedule", "pct"])).toEqual([
        { schedule: null, files },
      ]);
      expect(planTearPasses(dir, files, ["--replay", "tpbt1_abc"])).toEqual([
        { schedule: null, files },
      ]);
      expect(planTearPasses(dir, files, ["--json"])).toEqual([{ schedule: null, files }]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
