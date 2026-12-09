import { expect, test } from "bun:test";
import { join } from "node:path";
import {
  DEFAULT_PRODUCT_TELEMETRY_SETTINGS,
  GrantGate,
  HostId,
  LinkedDevice,
  LinkedDeviceId,
  NotGranted,
  PRODUCT_TELEMETRY_SETTING_KEY,
  SessionId,
  SettingsRpcs,
  TelemetryInstallationId,
  TelemetryRpcs,
  UserAccessGate,
} from "@polaris/protocol";
import { RelayAddress } from "@polaris/protocol/relay";
import { HeartbeatTelemetryReport, toUtcHour } from "@polaris/telemetry";
import { Effect, Layer } from "effect";
import { RpcMiddleware, RpcTest } from "effect/rpc";
import { grantGateFor } from "../extensions/connection.ts";
import { ConnectionDevice } from "../linkedDevices/connection.ts";
import { tempDir } from "../platform/tempDir.testing.ts";
import { hostSettings } from "../settings/index.ts";
import { settingsAccessAt, settingsRpcHandlersAt } from "../settings/rpc.ts";
import { daemonTelemetryLayer } from "../telemetry/send/index.ts";
import { reportQueue } from "../telemetry/send/queue.ts";
import { userAccessGateFor } from "../transport/userAccess.ts";
import { userAccessRegistry } from "../userAccess/index.ts";
import { TelemetryRpcHandlers } from "./telemetry.ts";

class PreviewAnnotation extends RpcMiddleware.Service<PreviewAnnotation>()(
  "test/PreviewAnnotation"
) {}

const phone = new LinkedDevice({
  id: LinkedDeviceId.make("dev_1"),
  name: "Test Phone",
  relayAddress: RelayAddress.make("A".repeat(22)),
  noiseKey: "B".repeat(43),
  createdAt: "2026-12-09T00:00:00Z",
  lastUsedAt: null,
  unlinkedAt: null,
});

const makePreview = (now: number) =>
  HeartbeatTelemetryReport.make({
    installationId: TelemetryInstallationId.make("d43aa76bfd23b538562f512209b117f7"),
    schemaVersion: 1,
    kind: "heartbeat",
    origin: "live",
    processKind: "daemon",
    channel: "stable",
    hour: toUtcHour(now),
    appVersion: "0.14.0",
    environment: { os: "linux", arch: "arm64", performanceClass: "low", harnesses: [] },
  });

test.each([false, true])(
  "lastReport redacts only the Installation ID for a Linked Device (device=%p)",
  (linked) => {
    const root = tempDir();
    const now = Date.now();
    const settingsPath = join(root, "host-settings.json");
    const queuePath = join(root, "telemetry", "reports.json");
    const report = makePreview(now);
    reportQueue(queuePath).enqueue(report, now);

    const middleware = PreviewAnnotation.of((effect, { client }) => {
      if (linked) client.annotate(ConnectionDevice, phone);

      return effect;
    });

    return Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const client = yield* RpcTest.makeClient(TelemetryRpcs.middleware(PreviewAnnotation));
          expect(yield* client["telemetry.status"]({})).toMatchObject({
            state: "held",
            queuedReports: 1,
          });
          expect(yield* client["telemetry.lastReport"]({})).toEqual({
            report: {
              ...report,
              installationId: linked ? "(shown on your computer)" : report.installationId,
            },
            hour: report.hour,
            sentAt: null,
          });
        }).pipe(
          Effect.provide(
            TelemetryRpcHandlers.pipe(
              Layer.provide(
                daemonTelemetryLayer({
                  settingsPath,
                  queuePath,
                  env: {},
                  build: { channel: "stable", isDevelopment: false },
                  version: report.appVersion,
                })
              )
            )
          ),
          Effect.provideService(PreviewAnnotation, middleware)
        )
      )
    );
  }
);

test("an Agent Session cannot change productTelemetry even with an enrolled connection", () => {
  const path = join(tempDir(), "host-settings.json");
  const store = hostSettings(path);
  const saved = { ...DEFAULT_PRODUCT_TELEMETRY_SETTINGS, explicit: true, usageMetrics: false };
  store.set(PRODUCT_TELEMETRY_SETTING_KEY, saved);

  return Effect.runPromise(
    Effect.gen(function* () {
      const access = yield* settingsAccessAt(() => path);

      const refused = yield* Effect.flip(
        access.set(
          {
            scope: "host",
            key: PRODUCT_TELEMETRY_SETTING_KEY,
            value: DEFAULT_PRODUCT_TELEMETRY_SETTINGS,
          },
          { kind: "agentSession", sessionId: SessionId.make("agent-test") },
          true
        )
      );

      expect(refused).toBeInstanceOf(NotGranted);
      expect(refused).toMatchObject({
        needed: null,
        reason: "Only the user can change productTelemetry.",
      });
      expect(store.get(PRODUCT_TELEMETRY_SETTING_KEY).value).toEqual(saved);
    })
  );
});

test("a Linked Device can write the user-only Host telemetry setting without a Desktop App key", () => {
  const root = tempDir();
  const path = join(root, "host-settings.json");

  const consent = {
    ...DEFAULT_PRODUCT_TELEMETRY_SETTINGS,
    noticeDismissedAt: "2026-12-09T00:00:00Z",
  };

  const transport = { tokenRequired: () => false, deviceOf: () => phone };

  const registry = userAccessRegistry({
    hostId: HostId.make("host-test"),
    file: join(root, "user-access.json"),
  });

  const group = SettingsRpcs.middleware(GrantGate).middleware(UserAccessGate);

  return Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const client = yield* RpcTest.makeClient(group);
        yield* client["settings.set"]({
          scope: "host",
          key: PRODUCT_TELEMETRY_SETTING_KEY,
          value: consent,
        });
        expect(hostSettings(path).get(PRODUCT_TELEMETRY_SETTING_KEY)).toMatchObject({
          overridden: true,
          userOnly: true,
          value: consent,
        });
      }).pipe(
        Effect.provide(settingsRpcHandlersAt(() => path)),
        Effect.provideService(GrantGate, grantGateFor(transport)),
        Effect.provideService(UserAccessGate, userAccessGateFor(transport, registry))
      )
    )
  );
});
