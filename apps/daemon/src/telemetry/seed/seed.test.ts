import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkPlausible, decodeTelemetryReport } from "@polaris/telemetry/report";
import type { TelemetryFetch } from "@polaris/telemetry/send";
import { Schema } from "effect";
import { runCommands } from "../../cli/index.ts";
import { tempDir } from "../../platform/tempDir.testing.ts";
import { parseSeedArgs, parseSeedDate, runTelemetryCommand, seedTelemetry } from "./index.ts";
import { createSeedFixture, persistSeedConsent, RELEASE_SEED_MAIN } from "./seed.testing.ts";

const NOW_MS = Date.parse("2026-12-09T12:30:00.000Z");

const captureIO = () => {
  const out: Array<string> = [];
  const err: Array<string> = [];

  return {
    outLines: out,
    errLines: err,
    io: {
      tty: false,
      stdinTTY: true,
      readStdin: async () => "",
      out: (line: string) => {
        out.push(line);
      },
      err: (line: string) => {
        err.push(line);
      },
    },
  };
};

describe("telemetry seed argument and date parsing", () => {
  test("parses YYYY-MM-DD and ISO timestamps with timezone into UTC hours", () => {
    expect(parseSeedDate("2026-12-01")).toBe("2026-12-01T00:00:00Z");
    expect(parseSeedDate("2026-12-01T14:45:12Z")).toBe("2026-12-01T14:00:00Z");
    expect(parseSeedDate("2026-12-01T10:30:00-05:00")).toBe("2026-12-01T15:00:00Z");

    expect(() => parseSeedDate("2026-02-30")).toThrow(/Invalid calendar date/);
    expect(() => parseSeedDate("not-a-date")).toThrow(/Invalid --since/);
    expect(() => parseSeedDate("2026-12-01T10:00:00")).toThrow(/Invalid --since/);
  });

  test("validates required flags and conflicting options", () => {
    expect(() => parseSeedArgs(["--dry-run"])).toThrow(/--since/);
    expect(() => parseSeedArgs(["--since", "2026-12-01", "--bogus"])).toThrow(/Unknown flag/);
    expect(() =>
      parseSeedArgs(["--since", "2026-12-01", "--usage-db", "/tmp/u.sqlite", "--no-usage"])
    ).toThrow(/Cannot combine/);

    const parsed = parseSeedArgs(["--since=2026-12-07", "--dry-run", "--json"]);
    expect(parsed.sinceHour).toBe("2026-12-07T00:00:00Z");
    expect(parsed.dryRun).toBe(true);
    expect(parsed.json).toBe(true);

    const printOnly = parseSeedArgs(["--print-id", "--json"]);
    expect(printOnly.printId).toBe(true);
    expect(printOnly.sinceHour).toBeNull();
    expect(printOnly.json).toBe(true);
  });
});

describe("telemetry seed upload consent", () => {
  test.each([
    {
      name: "missing settings",
      reason: "notice-pending",
      choice: null,
      mainPath: RELEASE_SEED_MAIN,
      action: "Settings → Product telemetry",
    },
    {
      name: "notice not seen",
      reason: "notice-pending",
      choice: { noticeDismissedAt: null },
      mainPath: RELEASE_SEED_MAIN,
      action: "Settings → Product telemetry",
    },
    {
      name: "usage metrics off while crash reports are on",
      reason: "user-disabled",
      choice: { explicit: true, usageMetrics: false, crashReports: true },
      mainPath: RELEASE_SEED_MAIN,
      action: "Usage metrics",
    },
    {
      name: "source build",
      reason: "development-build",
      choice: {},
      mainPath: Bun.main,
      action: "release build",
    },
    {
      name: "source build in a directory resembling Bun's embedded filesystem",
      reason: "development-build",
      choice: {},
      mainPath: join(import.meta.dir, "~BUN", "root", "polaris.ts"),
      action: "release build",
    },
  ])(
    "refuses $name without requesting registration or ingest",
    async ({ reason, choice, mainPath, action }) => {
      const home = tempDir();
      createSeedFixture({
        stateDbPath: join(home, "state.sqlite"),
        usageDbPath: join(home, "usage.sqlite"),
      });

      if (choice !== null) persistSeedConsent(home, choice);
      const requests: Array<string> = [];

      const request: TelemetryFetch = async (url) => {
        requests.push(url);

        return new Response(null, { status: 204 });
      };

      const main = Bun.main;

      Reflect.set(Bun, "main", mainPath);

      try {
        const result = await seedTelemetry({
          sinceHour: "2026-12-07T00:00:00Z",
          home,
          env: {},
          now: () => NOW_MS,
          request,
        });

        expect(requests).toEqual([]);
        expect(result).toMatchObject({ status: "blocked", reason });
        expect(result.status === "blocked" && result.message).toContain(action);
        expect(existsSync(join(home, "telemetry"))).toBe(false);

        if (choice === null) expect(existsSync(join(home, "host-settings.json"))).toBe(false);
      } finally {
        Reflect.set(Bun, "main", main);
      }
    }
  );

  test.each(["--state-db", "--usage-db"])("requires --dry-run with %s", async (flag) => {
    const home = tempDir();
    const otherHome = tempDir();

    for (const root of [home, otherHome]) {
      createSeedFixture({
        stateDbPath: join(root, "state.sqlite"),
        usageDbPath: join(root, "usage.sqlite"),
      });
    }

    persistSeedConsent(home);
    const path = join(otherHome, flag === "--state-db" ? "state.sqlite" : "usage.sqlite");
    const args = ["seed", "--since", "2026-12-07", "--home", home, flag, path];
    const attempts: Array<string> = [];

    const request: TelemetryFetch = async (url) => {
      attempts.push(url);

      return new Response(null, { status: 403 });
    };

    const overrides = { env: {}, now: () => NOW_MS, request };
    const live = captureIO();
    const dry = captureIO();
    const main = Bun.main;
    Reflect.set(Bun, "main", RELEASE_SEED_MAIN);

    try {
      expect(await runTelemetryCommand(args, live.io, overrides)).toBe(1);
      expect(live.errLines.join("\n")).toContain("--dry-run");
      expect(await runTelemetryCommand([...args, "--dry-run"], dry.io, overrides)).toBe(0);
      expect(dry.outLines.join("\n")).toContain("Total: 2 hours, 3 turns");
      expect(attempts).toEqual([]);
      expect(existsSync(join(home, "telemetry"))).toBe(false);
    } finally {
      Reflect.set(Bun, "main", main);
    }
  });

  test.skipIf(process.platform === "win32")(
    "refuses live upload when a canonical database is a symlink outside the consenting home",
    async () => {
      const home = tempDir();
      const otherHome = tempDir();
      const stateDbPath = join(home, "state.sqlite");
      const usageDbPath = join(otherHome, "usage.sqlite");
      createSeedFixture({ stateDbPath, usageDbPath });
      symlinkSync(usageDbPath, join(home, "usage.sqlite"));
      persistSeedConsent(home);

      const main = Bun.main;
      Reflect.set(Bun, "main", RELEASE_SEED_MAIN);

      try {
        const result = await seedTelemetry({
          sinceHour: "2026-12-07T00:00:00Z",
          home,
          env: {},
          now: () => NOW_MS,
          request: async () => new Response(null, { status: 403 }),
        });

        expect(result).toMatchObject({ status: "invalid-environment" });
        expect(existsSync(join(home, "telemetry"))).toBe(false);
      } finally {
        Reflect.set(Bun, "main", main);
      }
    }
  );
});

describe("telemetry seed dry-run, read-only access, and DO_NOT_TRACK", () => {
  test.each([
    { sinceHour: "2026-12-07T10:00:00Z", untilHour: "2026-12-07T11:00:00Z", expected: [[]] },
    { sinceHour: "2026-12-07T11:00:00Z", untilHour: "2026-12-07T12:00:00Z", expected: [] },
  ] as const)("omits error counters without leaving an empty hour ($sinceHour)", async (window) => {
    const home = tempDir();
    createSeedFixture({
      stateDbPath: join(home, "state.sqlite"),
      usageDbPath: join(home, "usage.sqlite"),
      includeErrors: true,
    });

    const result = await seedTelemetry({
      sinceHour: window.sinceHour,
      untilHour: window.untilHour,
      dryRun: true,
      home,
      env: {},
      now: () => NOW_MS,
    });

    if (result.status !== "dry-run") throw new Error("expected dry-run result");
    expect(result.reports.map((report) => report.errors)).toEqual([...window.expected]);
  });
  test("folds read-only fixture databases into origin: seed Reports without writing disk or sending network", async () => {
    const root = tempDir();
    const stateDbPath = join(root, "state.sqlite");
    const usageDbPath = join(root, "usage.sqlite");
    createSeedFixture({ stateDbPath, usageDbPath });

    chmodSync(stateDbPath, 0o444);
    chmodSync(usageDbPath, 0o444);

    let fetchCalls = 0;

    const failRequest: TelemetryFetch = async () => {
      fetchCalls += 1;
      throw new Error("dry-run must never send network requests");
    };

    try {
      const result = await seedTelemetry({
        sinceHour: "2026-12-07T00:00:00Z",
        dryRun: true,
        home: root,
        version: "0.14.0",
        env: {},
        now: () => NOW_MS,
        request: failRequest,
      });

      expect(result.status).toBe("dry-run");

      if (result.status !== "dry-run") throw new Error("expected dry-run result");

      expect(fetchCalls).toBe(0);
      expect(existsSync(join(root, "telemetry"))).toBe(false);
      expect(result.installationId).toBeNull();
      expect(result.untilHour).toBe("2026-12-09T12:00:00Z");

      // Only the two completed hours in [2026-12-07, 2026-12-09T12:00Z) appear; current hour excluded.
      expect(result.reports.map((r) => r.hour)).toEqual([
        "2026-12-07T10:00:00Z",
        "2026-12-08T14:00:00Z",
      ]);

      for (const report of result.reports) {
        expect(report.origin).toBe("seed");
        expect(report.processKind).toBe("daemon");
        expect(checkPlausible(decodeTelemetryReport(report), { now: NOW_MS }).ok).toBe(true);
      }

      // Hour 1 includes usage.sqlite token overlay (350 out, 10,000 in) and excludes outside-Polaris 99,000.
      const h1 = result.reports[0]!;
      expect(h1.usage).toHaveLength(1);
      expect(h1.usage[0]).toMatchObject({
        harness: "claude",
        model: "claude-opus-5-5",
        sessionStart: "interactive",
        turns: 1,
        inputTokens: 10_000,
        outputTokens: 350,
        cacheReadTokens: 40_000,
        cacheWriteTokens: 2_500,
        generationMs: 2_500,
      });
      expect(h1.features).toEqual([{ feature: "visualizations", count: 1 }]);

      // Hour 2 folds unknown model to "custom" and classifies reviewer origin.
      const h2 = result.reports[1]!;
      expect(h2.usage.map((u) => `${u.harness}:${u.model}:${u.sessionStart}:${u.turns}`)).toEqual([
        "claude:custom:interactive:1",
        "codex:gpt-6.2-sol:reviewer:1",
      ]);

      expect(result.summary.hours).toBe(2);
      expect(result.summary.turns).toBe(3);
      expect(result.summary.pending).toBe(2);
      expect(result.summary.alreadySeeded).toBe(0);
      expect(result.summary.implausible).toBe(0);
    } finally {
      chmodSync(stateDbPath, 0o644);
      chmodSync(usageDbPath, 0o644);
    }
  });

  test("reads WAL-mode snapshots lacking -wal/-shm sidecars strictly read-only without creating sidecar files", async () => {
    const root = tempDir("polaris-test-#%-");
    const stateDbPath = join(root, "state.sqlite");
    const usageDbPath = join(root, "usage.sqlite");
    createSeedFixture({ stateDbPath, usageDbPath });

    // Checkpoint and strip -wal/-shm (same state as `sqlite3 .backup` or a cleanly closed WAL store).
    for (const dbPath of [stateDbPath, usageDbPath]) {
      const db = new Database(dbPath);

      try {
        db.run("PRAGMA wal_checkpoint(TRUNCATE)");
      } finally {
        db.close();
      }

      rmSync(`${dbPath}-wal`, { force: true });
      rmSync(`${dbPath}-shm`, { force: true });
      chmodSync(dbPath, 0o444);
    }

    try {
      const result = await seedTelemetry({
        sinceHour: "2026-12-07T00:00:00Z",
        dryRun: true,
        home: root,
        version: "0.14.0",
        env: {},
        now: () => NOW_MS,
      });

      expect(result.status).toBe("dry-run");

      if (result.status !== "dry-run") throw new Error("expected dry-run");
      expect(result.summary.hours).toBe(2);
      expect(result.summary.turns).toBe(3);
      expect(result.reports[0]?.usage[0]?.inputTokens).toBe(10_000);
      expect(existsSync(`${stateDbPath}-wal`)).toBe(false);
      expect(existsSync(`${stateDbPath}-shm`)).toBe(false);
      expect(existsSync(`${usageDbPath}-wal`)).toBe(false);
      expect(existsSync(`${usageDbPath}-shm`)).toBe(false);
    } finally {
      chmodSync(stateDbPath, 0o644);
      chmodSync(usageDbPath, 0o644);
    }
  });

  test.each(["wal", "shm"])(
    "refuses an orphaned -%s without creating the missing sidecar",
    async (sidecar) => {
      const root = tempDir();
      const stateDbPath = join(root, "state.sqlite");
      createSeedFixture({ stateDbPath, usageDbPath: join(root, "usage.sqlite") });

      const missing = `${stateDbPath}-${sidecar === "wal" ? "shm" : "wal"}`;
      rmSync(missing, { force: true });
      writeFileSync(`${stateDbPath}-${sidecar}`, "", { flag: "a" });

      let outcome: unknown;

      try {
        outcome = await seedTelemetry({
          sinceHour: "2026-12-07T00:00:00Z",
          dryRun: true,
          home: root,
          version: "0.14.0",
          env: {},
          now: () => NOW_MS,
        });
      } catch (error) {
        outcome = error;
      }

      expect(outcome).toBeInstanceOf(Error);
      expect(outcome).toHaveProperty(
        "message",
        expect.stringContaining("Incomplete SQLite WAL sidecars")
      );
      expect(existsSync(missing)).toBe(false);
    }
  );

  test("honors DO_NOT_TRACK, POLARIS_TELEMETRY=0/no, and CI via resolveConsent without reading databases or sending", async () => {
    const root = tempDir();

    for (const [env, expectedReason] of [
      [{ DO_NOT_TRACK: "1" }, "do-not-track"],
      [{ DO_NOT_TRACK: "true" }, "do-not-track"],
      [{ POLARIS_TELEMETRY: "0" }, "env-disabled"],
      [{ POLARIS_TELEMETRY: "no" }, "env-disabled"],
      [{ CI: "true" }, "ci"],
    ] as const) {
      const res = await seedTelemetry({
        sinceHour: "2026-12-07T00:00:00Z",
        dryRun: true,
        home: root,
        version: "0.14.0",
        env,
        now: () => NOW_MS,
      });

      expect(res.status).toBe("blocked");

      if (res.status === "blocked") expect(res.reason).toBe(expectedReason);
    }

    const { io, errLines } = captureIO();

    const code = await runTelemetryCommand(
      ["seed", "--since", "2026-12-07", "--dry-run", "--home", root],
      io,
      { env: { DO_NOT_TRACK: "1" }, now: () => NOW_MS }
    );

    expect(code).toBe(1);
    expect(errLines.join("\n")).toContain("DO_NOT_TRACK");
  });

  test("returns exit 3 when state.sqlite or an explicit usage.sqlite is missing", async () => {
    const root = tempDir();
    const missing = captureIO();

    expect(
      await runTelemetryCommand(
        ["seed", "--since", "2026-12-07", "--dry-run", "--home", root],
        missing.io,
        { env: {}, now: () => NOW_MS }
      )
    ).toBe(3);

    createSeedFixture({
      stateDbPath: join(root, "state.sqlite"),
      usageDbPath: join(root, "usage.sqlite"),
    });

    const missingUsage = captureIO();

    expect(
      await runTelemetryCommand(
        [
          "seed",
          "--since",
          "2026-12-07",
          "--dry-run",
          "--home",
          root,
          "--usage-db",
          join(root, "absent-usage.sqlite"),
        ],
        missingUsage.io,
        { env: {}, now: () => NOW_MS }
      )
    ).toBe(3);
  });

  test("routes `polaris telemetry seed` through apps/daemon/src/cli/index.ts with human and JSON summaries", async () => {
    const root = tempDir();
    createSeedFixture({
      stateDbPath: join(root, "state.sqlite"),
      usageDbPath: join(root, "usage.sqlite"),
    });

    const help = captureIO();
    expect(await runCommands(["telemetry", "--help"], help.io)).toBe(0);
    expect(help.outLines.join("\n")).toContain("polaris telemetry seed --since <date>");

    const badUsage = captureIO();
    expect(await runCommands(["telemetry", "seed"], badUsage.io)).toBe(2);

    const human = captureIO();

    expect(
      await runTelemetryCommand(
        ["seed", "--since", "2026-12-07", "--dry-run", "--home", root],
        human.io,
        { env: {}, now: () => NOW_MS, version: "0.14.0" }
      )
    ).toBe(0);

    const humanText = human.outLines.join("\n");
    expect(humanText).toContain("Dry run: no Telemetry Reports sent.");
    expect(humanText).toContain("2026-12-07T10:00:00Z");
    expect(humanText).toContain("2026-12-08T14:00:00Z");
    expect(humanText).toContain("claude-opus-5-5");
    expect(humanText).toContain("gpt-6.2-sol");
    expect(humanText).toContain("Total: 2 hours, 3 turns");

    const jsonCap = captureIO();

    expect(
      await runTelemetryCommand(
        ["seed", "--since", "2026-12-07", "--dry-run", "--json", "--home", root],
        jsonCap.io,
        { env: {}, now: () => NOW_MS, version: "0.14.0" }
      )
    ).toBe(0);

    const parsed = Schema.decodeUnknownSync(
      Schema.fromJsonString(
        Schema.Struct({
          dryRun: Schema.Literal(true),
          summary: Schema.Struct({ hours: Schema.Number, turns: Schema.Number }),
          reports: Schema.Array(
            Schema.Struct({ hour: Schema.String, origin: Schema.Literal("seed") })
          ),
        })
      )
    )(jsonCap.outLines.join("\n"));

    expect(parsed.summary).toEqual({ hours: 2, turns: 3 });
    expect(parsed.reports.map((r) => r.hour)).toEqual([
      "2026-12-07T10:00:00Z",
      "2026-12-08T14:00:00Z",
    ]);
  });
});
