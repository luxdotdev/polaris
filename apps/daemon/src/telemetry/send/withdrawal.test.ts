import { expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { statSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  DEFAULT_PRODUCT_TELEMETRY_SETTINGS as DEFAULTS,
  PRODUCT_TELEMETRY_SETTING_KEY,
} from "@polaris/protocol";
import { ProfileId, type HourlyTelemetryReport } from "@polaris/telemetry/report";
import { reportQueue } from "@polaris/telemetry/send";
import { Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import { tempDir } from "../../platform/tempDir.testing.ts";
import { hostSettings } from "../../settings/index.ts";
import { profileDayStore } from "../diagnostics/profileBudget.ts";
import {
  DaemonTelemetry,
  daemonTelemetryLayer,
  DaemonTelemetrySource,
  daemonTelemetryWithDiagnostics,
} from "./index.ts";

const start = Date.parse("2026-12-01T12:05:00Z");

const allOn = {
  ...DEFAULTS,
  explicit: true,
  usageMetrics: true,
  crashReports: true,
  cpuProfiles: true,
};

const draft = (hour: string): Omit<HourlyTelemetryReport, "installationId"> => ({
  schemaVersion: 1,
  kind: "hourly",
  processKind: "daemon",
  origin: "live",
  channel: "stable",
  appVersion: "0.14.0",
  hour,
  environment: { os: "darwin", arch: "arm64", performanceClass: "high", harnesses: [] },
  histograms: {},
  usage: [],
  features: [{ feature: "review", count: 3 }],
  onboarding: [],
  errors: [{ tag: "harness-timeout", count: 2 }],
});

const fixture = () => {
  const root = tempDir();
  const queuePath = join(root, "reports.json");
  const settingsPath = join(root, "host-settings.json");
  const settings = hostSettings(settingsPath);
  settings.set(PRODUCT_TELEMETRY_SETTING_KEY, allOn);

  return {
    queuePath,
    settings,
    options: {
      queuePath,
      settingsPath,
      env: {},
      build: { channel: "stable" as const, isDevelopment: false },
      version: "0.14.0",
      jitterMs: 5 * 60_000,
    },
  };
};

test("a tier withdrawn before the sender has loaded is removed from the queue without a tick", async () => {
  const { queuePath, settings, options } = fixture();
  reportQueue(queuePath).enqueue(draft("2026-12-01T11:00:00Z"), start);
  const { size } = statSync(queuePath);

  await Effect.runPromise(
    Effect.gen(function* () {
      yield* TestClock.setTime(start);
      yield* Effect.gen(function* () {
        yield* DaemonTelemetry;
        // Off and on again before the sender's import resolves: the withdrawal still counts.
        settings.set(PRODUCT_TELEMETRY_SETTING_KEY, { ...allOn, crashReports: false });
        settings.set(PRODUCT_TELEMETRY_SETTING_KEY, allOn);

        // By size: on Windows, the file can't be replaced while a poll has it open to read.
        yield* Effect.promise(async () => {
          while (statSync(queuePath).size === size) await Bun.sleep(1);
        });
      }).pipe(Effect.provide(daemonTelemetryLayer(options)));
    }).pipe(Effect.provide(TestClock.layer()))
  );

  expect(reportQueue(queuePath).read(start).reports).toEqual([
    { ...draft("2026-12-01T11:00:00Z"), errors: [] },
  ]);
});

test.each([
  { drafts: ["11", "12"], linked: "11", hours: ["11", "12"] },
  { drafts: ["12"], linked: "11", hours: ["11", "12"] },
])("a CPU Profile is linked from the hour it was uploaded in ($drafts)", async (scenario) => {
  const { queuePath, settings, options } = fixture();
  const hourOf = (hour: string) => `2026-12-01T${hour}:00:00Z`;
  const id = ProfileId.make("a".repeat(32));
  const ticked = Promise.withResolvers<void>();

  const source = Layer.succeed(DaemonTelemetrySource)({
    collect: () => Effect.succeed(scenario.drafts.map((hour) => draft(hourOf(hour)))),
  });

  settings.set(PRODUCT_TELEMETRY_SETTING_KEY, {
    ...allOn,
    noticeDismissedAt: new Date(start).toISOString(),
  });
  profileDayStore(join(dirname(queuePath), "profile-day")).recordUploaded(
    id,
    Date.parse(hourOf(scenario.linked))
  );

  const layer = daemonTelemetryWithDiagnostics(
    {
      ...options,
      onTickComplete: ticked.resolve,
      // Ingest is down, so what was queued stays there to look at.
      request: async () => new Response(null, { status: 503 }),
    },
    { processTarget: new EventEmitter() }
  ).pipe(Layer.provide(source));

  await Effect.runPromise(
    Effect.gen(function* () {
      yield* TestClock.setTime(start);
      yield* Effect.gen(function* () {
        yield* DaemonTelemetry;
        yield* TestClock.setTime(start + 3_600_000);
        yield* Effect.promise(() => ticked.promise);
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.provide(TestClock.layer()))
  );

  const queued = reportQueue(queuePath).read(start).reports;

  expect(
    queued.map((report) => [report.hour, report.kind === "hourly" ? report.cpuProfileId : null])
  ).toEqual(
    scenario.hours.map((hour) => [hourOf(hour), hour === scenario.linked ? id : undefined])
  );
});
