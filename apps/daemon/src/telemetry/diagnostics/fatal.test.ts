import { expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_PRODUCT_TELEMETRY_SETTINGS as settings,
  PRODUCT_TELEMETRY_SETTING_KEY as key,
} from "@polaris/protocol";
import { Effect } from "effect";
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
    setImmediate(() => {
      const error = new Error('fatal-probe-secret');
      ${kind === "throw" ? "throw error;" : "void Promise.reject(error);"}
    });
    yield* Effect.promise(() => Bun.sleep(100));
  }), daemonDiagnosticsLayer({ telemetryDir, settingsPath, env: {}, build: { channel: 'stable', isDevelopment: false }, version: '0.14.0' })));
`;

for (const kind of ["throw", "reject"] as const) {
  test(`Bun keeps its default fatal exit for ${kind} with Diagnostics enabled`, () => {
    const root = tempDir();

    const child = Bun.spawnSync([process.execPath, "-e", fatalProbe(kind, root)], {
      cwd: join(import.meta.dir, "../../.."),
    });

    expect(child.exitCode).toBe(1);
    expect(child.stderr.toString()).toContain("fatal-probe-secret");

    const queued = join(root, "crashes.json");

    if (kind === "throw") {
      const report = readFileSync(queued, "utf8");
      expect(report).toContain('"tag":"crash-uncaught"');
      expect(report).not.toContain("fatal-probe-secret");
    }
  });
}
