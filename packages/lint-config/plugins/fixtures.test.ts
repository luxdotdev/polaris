import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { Schema } from "effect";

const BIN = join(import.meta.dir, "../../../node_modules/.bin");

/** A tool's launcher; on Windows Bun writes it as `<name>.exe`. */
const bin = (name: string) => join(BIN, process.platform === "win32" ? `${name}.exe` : name);

const OXLINT = bin("oxlint");

/** Outside the repo oxlint finds its type-aware `tsgolint` only on PATH, which plain `bun test` leaves out. */
const env = { ...process.env, OXLINT_TSGOLINT_PATH: bin("tsgolint") };

const Report = Schema.Struct({
  diagnostics: Schema.Array(
    Schema.Struct({
      code: Schema.String,
      filename: Schema.String,
      labels: Schema.optional(
        Schema.Array(Schema.Struct({ span: Schema.Struct({ line: Schema.Number }) }))
      ),
    })
  ),
});

/** Spawning oxlint with its JS plugins takes several seconds on a cold CI runner. */
const SPAWN_TIMEOUT_MS = 60_000;

/** Runs oxlint on one plugin's fixtures with that plugin's fixture config. */
function runFixtures(plugin: string) {
  const dir = join(import.meta.dir, plugin, "test");

  const run = Bun.spawnSync(
    [OXLINT, "-c", "fixtures.oxlintrc.json", "--format", "json", "fixtures"],
    { cwd: dir }
  );

  const report = Schema.decodeUnknownSync(Schema.fromJsonString(Report))(run.stdout.toString());

  return report.diagnostics;
}

const reports = new Map<string, ReturnType<typeof runFixtures>>();

/** One plugin's fixture report: the fixtures never change during a run, so oxlint runs once. */
function lintFixtures(plugin: string) {
  const report = reports.get(plugin) ?? runFixtures(plugin);

  reports.set(plugin, report);

  return report;
}

/** Each security rule's reports as `file:line`, sorted. */
const securityReports = (rule: string) =>
  lintFixtures("security")
    .filter((d) => d.code === `security(${rule})`)
    .map((d) => `${d.filename.replace("fixtures/", "")}:${d.labels?.[0]?.span.line ?? 0}`)
    .sort();

const lines = (file: string, numbers: ReadonlyArray<number>) =>
  numbers.map((line) => `${file}:${line}`);

describe("security plugin: each guard reports what was planted, and nothing allowlisted or exempt", () => {
  test.each([
    [
      "git-spawn",
      [
        ...lines("daemon/spawns.ts", [6, 10, 11, 12, 13, 14, 15, 16, 17, 18]),
        // An allowlisted safe-path user that stopped calling safeConfigEnv.
        "daemon/unsafe-stream.ts:2",
        // The gate starting a bare `git`.
        ...lines("daemon/git/git.ts", [12, 13]),
      ],
    ],
    ["git-config-mode", lines("daemon/host-config.ts", [6, 7, 8])],
    ["image-decode", lines("renderer/decodes.tsx", [2, 7, 8, 9, 10, 11, 12, 13])],
    ["repository-env", lines("setup/run.ts", [8, 9, 10, 11])],
    [
      "spawn-path",
      [
        ...lines("programs/spawns.ts", [12, 13, 14, 15, 16, 17, 18, 19, 20, 21]),
        // Allowlisted "resolved": a bare literal and Bun.which still report.
        ...lines("programs/resolved.ts", [6, 7]),
      ],
    ],
  ])(
    "security/%s",
    (rule, expected) => {
      expect(securityReports(rule)).toEqual([...expected].sort());
    },
    SPAWN_TIMEOUT_MS
  );
});

test(
  "Polaris determinism rules report planted cases and leave valid neighbours and production code alone",
  () => {
    const actual = lintFixtures("polaris")
      .filter((diagnostic) => diagnostic.filename.includes("fixtures/determinism"))
      .map((d) => `${d.code}:${d.filename}:${d.labels?.[0]?.span.line ?? 0}`)
      .sort();

    const planted = [
      ["no-stopwatch-assertion", [8, 9]],
      ["no-test-math-random", [13]],
      ["seed-fast-check", [17, 18, 20]],
      ["no-external-test-fetch", [25]],
      ["no-fixed-test-port", [33]],
      ["no-unpaired-test-env-mutation", [36, 37]],
      ["no-unpaired-test-global-mutation", [38, 39]],
      ["no-tautological-assertion", [55, 56]],
      ["no-empty-test", [60]],
    ] as const;

    expect(actual).toEqual(
      planted
        .flatMap(([rule, hits]) =>
          hits.map((line) => `polaris(${rule}):fixtures/determinism.testing.ts:${line}`)
        )
        .sort()
    );
  },
  SPAWN_TIMEOUT_MS
);

describe("custom oxlint plugins", () => {
  test(
    "polaris/no-long-comment reports each over-long group once",
    () => {
      const diagnostics = lintFixtures("polaris").filter(
        (d) => d.code === "polaris(no-long-comment)"
      );

      expect(
        diagnostics.map((d) => `${d.filename}:${d.labels?.[0]?.span.line ?? 0}`).toSorted()
      ).toEqual(lines("fixtures/long-comment.ts", [1, 6, 11, 17]).toSorted());
    },
    SPAWN_TIMEOUT_MS
  );

  test(
    "polaris/no-module-mock reports bun's mock.module under any name, and no other module()",
    () => {
      const diagnostics = lintFixtures("polaris").filter(
        (d) => d.code === "polaris(no-module-mock)"
      );

      expect(
        diagnostics.map((d) => `${d.filename}:${d.labels?.[0]?.span.line ?? 0}`).toSorted()
      ).toEqual(lines("fixtures/module-mock.ts", [5, 6, 7, 8]).toSorted());
    },
    SPAWN_TIMEOUT_MS
  );

  test(
    "polaris/no-fixed-sleep reports fixed sleeps outside polls, races and TestClock",
    () => {
      const lines = lintFixtures("polaris")
        .filter((d) => d.code === "polaris(no-fixed-sleep)")
        .map((d) => `${d.filename}:${d.labels?.[0]?.span.line ?? 0}`)
        .sort();

      // A multi-line sleep reports on its first line; the silent function's lines never report.
      const over50 = [12, 13, 14, 15, 16, 17, 18, 19, 20, 23, 24, 25, 26, 27, 28];
      // Any length counts unless a loop polls with it; a `for…of` and a callback in a loop don't.
      const short = [65, 66, 67, 71, 74, 76];

      expect(lines).toEqual(
        [
          "fixtures/fixed-sleep-testclock.testing.ts:10",
          ...[...over50, ...short].map((line) => `fixtures/fixed-sleep.testing.ts:${line}`),
        ].sort()
      );
    },
    SPAWN_TIMEOUT_MS
  );

  test(
    "polaris/no-capped-poll reports polls that give up on a count or the clock, and only those",
    () => {
      const reported = lintFixtures("polaris")
        .filter((d) => d.code === "polaris(no-capped-poll)" && d.filename.includes("capped-poll"))
        .map((d) => d.labels?.[0]?.span.line ?? 0)
        .sort((a, b) => a - b);

      expect(reported).toEqual([7, 9, 16, 18, 25, 30, 35, 41]);
    },
    SPAWN_TIMEOUT_MS
  );

  test(
    "polaris/no-capped-poll leaves out the nightly tier and files CI never runs",
    () => {
      const root = mkdtempSync(join(tmpdir(), "no-capped-poll-"));
      const config = join(import.meta.dir, "polaris/test/fixtures.oxlintrc.json");

      const files = [
        "a.test.ts",
        "b.slow.test.ts",
        "c.testing.ts",
        "d.e2e.slow.test.ts",
        "alive.testing.ts",
        "src/daemon.ts",
        "e.e2e.test.ts",
        "f.nightly.test.ts",
        "g.live.testing.ts",
        "live.testing.ts",
      ];

      for (const file of files) {
        mkdirSync(dirname(join(root, file)), { recursive: true });
        writeFileSync(
          join(root, file),
          "export const wait = async (ready: () => boolean) => {\n  for (let i = 0; i < 9 && !ready(); i++) await Bun.sleep(5);\n};\n"
        );
      }

      const run = Bun.spawnSync([OXLINT, "-c", config, "--format", "json", "."], { cwd: root });
      const report = Schema.decodeUnknownSync(Schema.fromJsonString(Report))(run.stdout.toString());

      expect(report.diagnostics.map((d) => relative(".", d.filename)).sort()).toEqual([
        "a.test.ts",
        "alive.testing.ts",
        "b.slow.test.ts",
        "c.testing.ts",
        "d.e2e.slow.test.ts",
      ]);
    },
    SPAWN_TIMEOUT_MS
  );

  test(
    "polaris/no-fixed-sleep applies to tests and test helpers but not the nightly tier",
    () => {
      const root = mkdtempSync(join(tmpdir(), "no-fixed-sleep-"));
      const config = join(import.meta.dir, "polaris/test/fixtures.oxlintrc.json");

      const files = [
        "a.test.ts",
        "b.slow.test.ts",
        "c.test.tsx",
        "d.testing.ts",
        "e.tear.ts",
        "testing.ts",
        "testing/fake.ts",
        "src/daemon.ts",
        "src/fixture.tsx",
        "src/contest.ts",
        "src/real-time.nightly.test.ts",
        "ui/real-time.nightly.test.tsx",
        "src/nightly.test-helper.test.ts",
      ];

      for (const file of files) {
        mkdirSync(dirname(join(root, file)), { recursive: true });
        writeFileSync(join(root, file), "export const pause = () => Bun.sleep(1000);\n");
      }

      const run = Bun.spawnSync([OXLINT, "-c", config, "--format", "json", "."], { cwd: root });
      const report = Schema.decodeUnknownSync(Schema.fromJsonString(Report))(run.stdout.toString());

      expect(report.diagnostics.map((d) => relative(".", d.filename)).sort()).toEqual([
        "a.test.ts",
        "b.slow.test.ts",
        "c.test.tsx",
        "d.testing.ts",
        "e.tear.ts",
        "src/nightly.test-helper.test.ts",
        "testing.ts",
        "testing/fake.ts",
      ]);
    },
    SPAWN_TIMEOUT_MS
  );

  test(
    "polaris/await-expect-promise reports only unawaited rejects and resolves",
    () => {
      const diagnostics = lintFixtures("polaris").filter(
        (d) => d.code === "polaris(await-expect-promise)"
      );

      expect(diagnostics.map((d) => `${d.filename}:${d.labels?.[0]?.span.line ?? 0}`)).toEqual(
        lines("fixtures/unawaited-expect.ts", [7, 8, 9])
      );
    },
    SPAWN_TIMEOUT_MS
  );

  test(
    "polaris/effect-cleanup-return reports effects that may return a non-function",
    () => {
      const lines = lintFixtures("polaris")
        .filter((d) => d.code === "polaris(effect-cleanup-return)")
        .map((d) => `${d.filename}:${d.labels?.[0]?.span.line ?? 0}`);

      expect(lines).toEqual([
        "fixtures/effect-cleanup.tsx:9",
        "fixtures/effect-cleanup.tsx:10",
        "fixtures/effect-cleanup.tsx:11",
        "fixtures/effect-cleanup.tsx:12",
      ]);
    },
    SPAWN_TIMEOUT_MS
  );

  test(
    "polaris/no-ptr-argument reports bun:ffi ptr() passed straight to a call, however imported",
    () => {
      const lines = lintFixtures("polaris")
        .filter((d) => d.code === "polaris(no-ptr-argument)")
        .map((d) => `${d.filename}:${d.labels?.[0]?.span.line ?? 0}`);

      // Typed arrays, a stored BigInt(ptr()) and an offset ptr() kept in a const stay silent.
      expect(lines).toEqual([7, 8, 9, 10].map((line) => `fixtures/ptr-argument.ts:${line}`));
    },
    SPAWN_TIMEOUT_MS
  );

  test(
    "polaris/child-env reports Daemon launches without a built env, outside tests and the allowlist",
    () => {
      const lines = lintFixtures("polaris")
        .filter((d) => d.code === "polaris(child-env)")
        .map((d) => `${d.filename}:${d.labels?.[0]?.span.line ?? 0}`)
        .sort();

      // Built envs (direct, a const, a spread const, a choice, a literal) and regex.exec stay silent.
      expect(lines).toEqual(
        [9, 10, 11, 12, 13, 14, 15].map((line) => `fixtures/daemon/launches.ts:${line}`).sort()
      );
    },
    SPAWN_TIMEOUT_MS
  );

  test(
    "polaris/named-async-callback reports anonymous timer, promise and listener callbacks only",
    () => {
      const reported = lintFixtures("polaris")
        .filter((d) => d.code === "polaris(named-async-callback)")
        .map((d) => `${d.filename}:${d.labels?.[0]?.span.line ?? 0}`)
        .sort();

      const expected = [
        13, 14, 15, 16, 17, 18, 19, 21, 22, 25, 27, 32, 34, 37, 38, 39, 41, 42, 43, 44,
      ].map((line) => `fixtures/named-async-callback.ts:${line}`);

      expect(reported).toEqual(expected.sort());
    },
    SPAWN_TIMEOUT_MS
  );

  test(
    "polaris/named-async-callback is enabled only in apps/daemon non-test config",
    () => {
      const root = mkdtempSync(join(tmpdir(), "named-async-callback-"));
      const daemonConfig = join(import.meta.dir, "../../../apps/daemon/.oxlintrc.json");
      const sharedConfig = join(import.meta.dir, "../oxlint.json");

      const files = [
        "src/hot.ts",
        "src/hot.test.ts",
        "src/hot.slow.test.ts",
        "src/hot.testing.ts",
        "src/testing.ts",
        "src/testing/helper.ts",
        "src/fixtures/sample.ts",
        "scripts/smoke.ts",
      ];

      for (const file of files) {
        mkdirSync(dirname(join(root, file)), { recursive: true });
        writeFileSync(join(root, file), "export const run = () => setTimeout(() => {}, 10);\n");
      }

      const daemonRun = Bun.spawnSync([OXLINT, "-c", daemonConfig, "--format", "json", "."], {
        cwd: root,
        env,
      });

      const daemonReport = Schema.decodeUnknownSync(Schema.fromJsonString(Report))(
        daemonRun.stdout.toString()
      );

      expect(
        daemonReport.diagnostics
          .filter((d) => d.code === "polaris(named-async-callback)")
          .map((d) => relative(".", d.filename))
      ).toEqual(["src/hot.ts"]);

      const sharedRun = Bun.spawnSync(
        [OXLINT, "-c", sharedConfig, "--format", "json", "src/hot.ts"],
        { cwd: root, env }
      );

      const sharedReport = Schema.decodeUnknownSync(Schema.fromJsonString(Report))(
        sharedRun.stdout.toString()
      );

      expect(
        sharedReport.diagnostics.filter((d) => d.code === "polaris(named-async-callback)")
      ).toEqual([]);
    },
    SPAWN_TIMEOUT_MS
  );

  test(
    "sonarjs/cognitive-complexity reports only the tangled function",
    () => {
      const diagnostics = lintFixtures("sonarjs");

      expect(diagnostics.map((d) => [d.code, d.filename])).toEqual([
        ["sonarjs(cognitive-complexity)", "fixtures/complex.ts"],
      ]);
    },
    SPAWN_TIMEOUT_MS
  );
});
