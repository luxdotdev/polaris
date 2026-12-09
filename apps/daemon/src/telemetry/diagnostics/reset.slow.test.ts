import { expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_PRODUCT_TELEMETRY_SETTINGS,
  PRODUCT_TELEMETRY_SETTING_KEY,
} from "@polaris/protocol";
import { Deferred, Effect } from "effect";
import { tempDir } from "../../platform/tempDir.testing.ts";
import { hostSettings } from "../../settings/index.ts";
import { DaemonTelemetry, daemonTelemetryWithDiagnostics } from "../send/index.ts";
import { DaemonDiagnostics } from "./lazy.ts";

test("resetInstallationIds cancels an in-flight Daemon capture and deletes the crash and profile files", async () => {
  const root = tempDir();
  const settingsPath = join(root, "settings.json");
  const crashes = join(root, "crashes.json");
  const profiles = join(root, "profile-day");
  const processTarget = new EventEmitter();
  hostSettings(settingsPath).set(PRODUCT_TELEMETRY_SETTING_KEY, {
    ...DEFAULT_PRODUCT_TELEMETRY_SETTINGS,
    explicit: true,
    cpuProfiles: true,
    noticeDismissedAt: "2026-12-09T12:00:00Z",
  });

  await Effect.runPromise(
    Effect.gen(function* () {
      const started = yield* Deferred.make<AbortSignal>();
      const release = yield* Deferred.make<void>();

      const layer = daemonTelemetryWithDiagnostics(
        {
          queuePath: join(root, "reports.json"),
          settingsPath,
          env: {},
          build: { channel: "stable", isDevelopment: false },
          version: "0.14.0",
          jitterMs: 60_000,
        },
        {
          processTarget,
          captureProfile: async (_duration, signal) => {
            await Effect.runPromise(Deferred.succeed(started, signal));
            await Effect.runPromise(Deferred.await(release));

            return null;
          },
        }
      );

      yield* Effect.gen(function* () {
        const telemetry = yield* DaemonTelemetry;
        const diagnostics = yield* DaemonDiagnostics;
        const old = yield* telemetry.resetInstallationIds;
        processTarget.emit(
          "uncaughtExceptionMonitor",
          new Error("queued before reset"),
          "uncaughtException"
        );

        const capture = diagnostics.reportBudgetBreach({
          metric: "turn-latency",
          observedMs: 10_000,
        });

        const signal = yield* Deferred.await(started);
        expect(existsSync(crashes)).toBe(true);
        expect(existsSync(profiles)).toBe(true);

        try {
          const rotated = yield* telemetry.resetInstallationIds;
          expect(rotated.ids).toHaveLength(1);
          expect(rotated.ids[0]?.installationId).not.toBe(old.ids[0]?.installationId);
          expect(signal.aborted).toBe(true);
          expect(existsSync(crashes)).toBe(false);
          expect(existsSync(profiles)).toBe(false);
        } finally {
          yield* Deferred.succeed(release, undefined);
        }

        expect(yield* Effect.promise(() => capture)).toEqual({
          status: "skipped",
          reason: "aborted",
        });
        expect(diagnostics.pendingCrashCount()).toBe(0);
        expect(existsSync(profiles)).toBe(false);
      }).pipe(Effect.provide(layer));
    })
  );
}, 20_000);
