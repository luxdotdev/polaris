import { expect, test } from "bun:test";
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  ProfileId,
  TELEMETRY_QUEUE_MAX_AGE_MS,
  toUtcHour,
  type CrashReport,
} from "@polaris/telemetry";
import { Schema } from "effect";
import { tempDir } from "../../platform/tempDir.testing.ts";
import { crashQueue } from "./crashQueue.ts";
import { profileDayStore } from "./profileBudget.ts";

const HOUR_MS = 60 * 60 * 1_000;

const BASE = Date.parse("2026-12-09T12:00:00Z");

const crashAt = (hourMs: number, line: number): CrashReport => ({
  tag: "crash-uncaught",
  processKind: "daemon",
  appVersion: "0.14.0",
  channel: "stable",
  performanceClass: "mid",
  hour: toUtcHour(hourMs),
  frames: [
    {
      package: "@polaris/daemon",
      file: "src/engine/session.ts",
      line,
      column: 1,
      fn: "restart",
    },
  ],
});

test("crashQueue persists with mode 0600, deduplicates, expires past 7 days, and caps size dropping oldest", () => {
  const path = join(tempDir(), "telemetry", "crashes.json");
  const queue = crashQueue(path, 700);

  const first = crashAt(BASE - 2 * HOUR_MS, 10);
  const second = crashAt(BASE - HOUR_MS, 20);
  const third = crashAt(BASE, 30);

  expect(queue.enqueue(first, BASE)).toBe(true);
  expect(queue.enqueue(first, BASE)).toBe(false);
  expect(queue.enqueue(second, BASE)).toBe(true);
  expect(queue.enqueue(third, BASE)).toBe(true);

  if (process.platform !== "win32") expect(statSync(path).mode & 0o777).toBe(0o600);

  // Small 700-byte cap keeps only newest crashes.
  const reopened = crashQueue(path, 700);
  const kept = reopened.read(BASE);

  expect(kept.length).toBeGreaterThan(0);
  expect(kept.length).toBeLessThan(3);
  expect(kept.at(-1)?.hour).toBe(third.hour);

  // Past 7 days, all crashes expire.
  expect(reopened.read(BASE + TELEMETRY_QUEUE_MAX_AGE_MS + HOUR_MS)).toEqual([]);

  // Clear deletes file immediately.
  reopened.enqueue(crashAt(BASE, 99), BASE);
  expect(existsSync(path)).toBe(true);
  reopened.clear();
  expect(existsSync(path)).toBe(false);
});

test("profileDayStore enforces one capture per UTC day across restarts and resets at UTC midnight", () => {
  const path = join(tempDir(), "telemetry", "profile-day");
  const day1 = Date.parse("2026-12-09T23:55:00Z");
  const day2 = Date.parse("2026-12-10T00:00:01Z");
  const id = ProfileId.make("a".repeat(32));

  const store = profileDayStore(path);

  expect(store.canCaptureToday(day1)).toBe(true);
  store.markCaptured(day1);
  expect(store.canCaptureToday(day1)).toBe(false);

  // Survives restart on the same UTC day.
  const reopened = profileDayStore(path);

  expect(reopened.canCaptureToday(day1 + 60_000)).toBe(false);
  reopened.recordUploaded(id, day1);
  expect(reopened.takePending(toUtcHour(day1 - HOUR_MS))).toBeNull();
  expect(reopened.takePending(toUtcHour(day1))).toBe(id);
  expect(reopened.takePending(toUtcHour(day1))).toBeNull();

  // Still capped for the remainder of day 1, open again on day 2.
  expect(reopened.canCaptureToday(day1 + 120_000)).toBe(false);
  expect(reopened.canCaptureToday(day2)).toBe(true);

  reopened.reset();
  expect(existsSync(path)).toBe(false);
});

test.each(["native", "Windows"])(
  "lazy DaemonDiagnostics loads neither @noble crypto nor node:inspector at startup or while idle/off (%s cache paths)",
  (cachePaths) => {
    const root = tempDir();

    const script = String.raw`
    const { win32 } = await import("node:path");
    const { EventEmitter } = await import("node:events");
    const { Effect } = await import("effect");
    const { PRODUCT_TELEMETRY_SETTING_KEY } = await import("@polaris/protocol");
    const { hostSettings } = await import("./src/settings/index.ts");
    const { DaemonDiagnostics, daemonDiagnosticsLayer } = await import("./src/telemetry/diagnostics/lazy.ts");

    const loaded = () => {
      const cachePaths = ${JSON.stringify(cachePaths)};
      const paths = Object.keys(require.cache);
      const probePaths = cachePaths === "Windows" ? paths.map((path) => win32.normalize(path)) : paths;
      const keys = probePaths.map((path) => path.replaceAll("\\", "/"));
      return {
        noble: keys.filter((k) => k.includes("@noble")).length,
        inspector: keys.some((k) => k.includes("inspector")),
        runtime: keys.some((k) => k.endsWith("/telemetry/diagnostics/index.ts")),
        fatalMonitor: keys.some((k) => k.endsWith("/telemetry/diagnostics/fatal.ts")),
        crashStack: keys.some((k) => k.endsWith("/telemetry/src/crashStack.ts")),
      };
    };

    const afterImports = loaded();

    const run = async (name, crashReports, isDevelopment, noticeDismissedAt = "2026-12-09T12:00:00Z") => {
      const settingsPath = ${JSON.stringify(root)} + "/" + name + "-settings.json";
      hostSettings(settingsPath).set(PRODUCT_TELEMETRY_SETTING_KEY, {
        explicit: true,
        usageMetrics: crashReports,
        crashReports,
        cpuProfiles: false,
        noticeDismissedAt,
      });
      const layer = daemonDiagnosticsLayer({
        telemetryDir: ${JSON.stringify(root)} + "/" + name + "-telemetry",
        settingsPath,
        env: {},
        build: { channel: "stable", isDevelopment },
        version: "0.14.0",
        processTarget: new EventEmitter(),
      });
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const diag = yield* DaemonDiagnostics;
            yield* Effect.promise(() => diag.flushCrashes());
            const breach = yield* Effect.promise(() =>
              diag.reportBudgetBreach({ metric: "turn-latency", observedMs: 9_000 })
            );
            if (breach.status !== "skipped" || breach.reason !== "tier-off") {
              throw new Error("unexpected breach: " + JSON.stringify(breach));
            }
            diag.pendingCrashCount();
            diag.takeUploadedProfileId();
          }).pipe(Effect.provide(layer))
        )
      );
      return loaded();
    };

    const afterOff = await run("off", false, false);
    const afterDev = await run("dev", true, true);
    const afterHeld = await run("held", true, false, null);
    const afterIdleEnabled = await run("idle", true, false);

    console.log(JSON.stringify({ afterImports, afterOff, afterDev, afterHeld, afterIdleEnabled }));
  `;

    const proc = Bun.spawnSync(["bun", "-e", script], {
      cwd: join(import.meta.dir, "../../.."),
      stderr: "pipe",
      stdout: "pipe",
    });

    if (proc.exitCode !== 0) {
      throw new Error(`lazy probe failed: ${proc.stderr.toString()}`);
    }

    const Snapshot = Schema.Struct({
      noble: Schema.Number,
      inspector: Schema.Boolean,
      runtime: Schema.Boolean,
      fatalMonitor: Schema.Boolean,
      crashStack: Schema.Boolean,
    });

    const Probe = Schema.fromJsonString(
      Schema.Struct({
        afterImports: Snapshot,
        afterOff: Snapshot,
        afterDev: Snapshot,
        afterHeld: Snapshot,
        afterIdleEnabled: Snapshot,
      })
    );

    const out = Schema.decodeUnknownSync(Probe)(proc.stdout.toString().trim());

    const clean = {
      noble: 0,
      inspector: false,
      runtime: false,
      fatalMonitor: false,
      crashStack: false,
    };

    expect(out.afterImports).toEqual(clean);
    expect(out.afterOff).toEqual(clean);
    expect(out.afterDev).toEqual(clean);
    expect(out.afterHeld).toEqual(clean);
    expect(out.afterIdleEnabled).toEqual({ ...clean, fatalMonitor: true, crashStack: true });
  }
);
