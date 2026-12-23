import { expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_PRODUCT_TELEMETRY_SETTINGS as settings,
  PRODUCT_TELEMETRY_SETTING_KEY as key,
} from "@polaris/protocol";
import { CrashReport } from "@polaris/telemetry/crash";
import { Effect, Schema } from "effect";
import { tempDir } from "../../platform/tempDir.testing.ts";
import { hostSettings } from "../../settings/index.ts";
import { DaemonDiagnostics, daemonDiagnosticsLayer } from "./lazy.ts";

const build = { channel: "stable" as const, isDevelopment: false };

const off = { ...settings, explicit: true, usageMetrics: false, crashReports: false };

for (const choice of [settings, off]) {
  test(`Diagnostics installs no fatal listeners while ${choice.explicit ? "off" : "held"}`, async () => {
    const telemetryDir = tempDir();
    const settingsPath = join(telemetryDir, "settings.json");
    const processTarget = new EventEmitter();
    hostSettings(settingsPath).set(key, choice);

    await Effect.runPromise(
      Effect.gen(function* () {
        yield* DaemonDiagnostics;
        expect(processTarget.eventNames()).toEqual([]);
      }).pipe(
        Effect.provide(
          daemonDiagnosticsLayer({
            telemetryDir,
            settingsPath,
            processTarget,
            build,
            env: {},
            version: "0.14.0",
          })
        )
      )
    );
  });
}

const fatalProbe = (kind: "throw" | "reject", telemetryDir: string) => `
  const { DaemonDiagnostics, daemonDiagnosticsLayer } = await import('./src/telemetry/diagnostics/lazy.ts');
  const { DEFAULT_PRODUCT_TELEMETRY_SETTINGS, PRODUCT_TELEMETRY_SETTING_KEY } = await import('@polaris/protocol');
  const { hostSettings } = await import('./src/settings/index.ts');
  const { Effect } = await import('effect');
  const telemetryDir = ${JSON.stringify(telemetryDir)};
  const settingsPath = telemetryDir + '/settings.json';
  hostSettings(settingsPath).set(PRODUCT_TELEMETRY_SETTING_KEY, {
    ...DEFAULT_PRODUCT_TELEMETRY_SETTINGS,
    noticeDismissedAt: '2026-12-09T12:00:00Z',
  });
  await Effect.runPromise(Effect.provide(Effect.gen(function* () {
    yield* DaemonDiagnostics;
    if (process.listenerCount('uncaughtExceptionMonitor') !== 1) throw new Error('missing Diagnostics monitor');
    yield* Effect.promise(() => new Promise((resolve) => {
      setImmediate(() => {
        setImmediate(resolve);
        const error = new Error('fatal-probe-secret');
        ${kind === "throw" ? "throw error;" : "void Promise.reject(error);"}
      });
    }));
  }), daemonDiagnosticsLayer({ telemetryDir, settingsPath, env: {}, build: { channel: 'stable', isDevelopment: false }, version: '0.14.0' })));
`;

for (const kind of ["throw", "reject"] as const) {
  test(`Bun keeps its default fatal exit for ${kind} with Diagnostics enabled`, () => {
    const root = tempDir();

    const child = Bun.spawnSync([process.execPath, "-e", fatalProbe(kind, root)], {
      cwd: join(import.meta.dir, "../../.."),
    });

    const stderr = child.stderr.toString();
    expect(child.exitCode).toBe(1);
    expect(stderr).toContain("error: fatal-probe-secret");

    // Bun's monitor does not observe the default fatal rejection path.
    if (kind === "throw") {
      const queued = readFileSync(join(root, "crashes.json"), "utf8");

      const decodeQueue = Schema.decodeUnknownSync(
        Schema.fromJsonString(Schema.Struct({ crashes: Schema.Array(CrashReport) })),
        { onExcessProperty: "error" }
      );

      expect(decodeQueue(queued).crashes.map((report) => report.tag)).toEqual(["crash-uncaught"]);
      expect(queued).not.toContain("fatal-probe-secret");
    }
  });
}
