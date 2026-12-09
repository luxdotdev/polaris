import { expect, test } from "bun:test";
import { statSync } from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_PRODUCT_TELEMETRY_SETTINGS,
  PRODUCT_TELEMETRY_SETTING_KEY,
} from "@polaris/protocol";
import {
  ProfileId,
  resolveConsent,
  TELEMETRY_INGEST_URL,
  TELEMETRY_REGISTER_URL,
  toUtcHour,
} from "@polaris/telemetry";
import {
  decodeSignedTelemetryEnvelope,
  InstallationIdentityPublic,
  verifyEnvelope,
  verifyIdentity,
} from "@polaris/telemetry/identity";
import { Schema } from "effect";
import { tempDir } from "../../platform/tempDir.testing.ts";
import { hostSettings } from "../../settings/index.ts";
import { daemonTelemetryBuild, hostTelemetryConsent } from "../consent/index.ts";
import { createDelivery, HOUR_MS, type ReportDraft } from "./delivery.ts";
import { heartbeatReport } from "./heartbeat.ts";

const start = Date.parse("2026-12-01T12:05:00Z");

const version = "0.14.0";

const build = daemonTelemetryBuild(version, true);

const dismissed = {
  ...DEFAULT_PRODUCT_TELEMETRY_SETTINGS,
  noticeDismissedAt: new Date(start).toISOString(),
};

const disabled = {
  ...dismissed,
  explicit: true,
  usageMetrics: false,
  crashReports: false,
  cpuProfiles: false,
};

const idleSource = {
  collect: async (now: number, due: boolean) => {
    const report = due ? heartbeatReport(version, build.channel, now) : null;

    return report === null ? [] : [report];
  },
};

const activeSource = {
  collect: async (now: number): Promise<ReadonlyArray<ReportDraft>> => {
    const base = heartbeatReport(version, build.channel, now);

    if (base === null) throw new Error("expected a supported fixture platform");

    return [
      {
        kind: "hourly",
        processKind: "daemon",
        schemaVersion: 1,
        origin: "live",
        channel: build.channel,
        appVersion: version,
        hour: toUtcHour(now - HOUR_MS),
        environment: base.environment,
        usage: [],
        features: [],
        onboarding: [],
        histograms: {},
        errors: [{ tag: "harness-timeout", count: 2 }],
        cpuProfileId: ProfileId.make("a".repeat(32)),
      },
    ];
  },
};

const ingest = (reportResponses: Array<Response> = []) => {
  const registrationPath = new URL(TELEMETRY_REGISTER_URL).pathname;
  const reportsPath = new URL(TELEMETRY_INGEST_URL).pathname;
  const registrations: Array<InstallationIdentityPublic> = [];
  const received: Array<ReturnType<typeof decodeSignedTelemetryEnvelope>> = [];

  const decodeRegistration = Schema.decodeUnknownSync(InstallationIdentityPublic, {
    onExcessProperty: "error",
  });

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const path = new URL(request.url).pathname;

      if (request.method !== "POST") return new Response(null, { status: 405 });
      const payload = await request.json();

      if (path === registrationPath) {
        const registration = decodeRegistration(payload);

        if (!verifyIdentity(registration)) return new Response(null, { status: 422 });
        registrations.push(registration);

        return new Response(null, { status: 204 });
      }

      if (path !== reportsPath) return new Response(null, { status: 404 });

      if (!verifyEnvelope(payload)) return new Response(null, { status: 401 });
      received.push(decodeSignedTelemetryEnvelope(payload));

      return reportResponses.shift() ?? new Response(null, { status: 204 });
    },
  });

  return {
    registrations,
    received,
    registrationUrl: new URL(registrationPath, server.url).href,
    reportUrl: new URL(reportsPath, server.url).href,
    close: () => server.stop(true),
  };
};

test("holds the persisted heartbeat, then registers and sends a verified envelope once notice is dismissed", async () => {
  const root = tempDir();
  const settingsPath = join(root, "host-settings.json");
  const settings = hostSettings(settingsPath);
  const consent = hostTelemetryConsent(settingsPath, {}, build);
  let now = start;
  const server = ingest();
  const options = { ...server, queuePath: join(root, "telemetry", "reports.json"), now: () => now };
  const delivery = createDelivery(options, consent.current());
  const unsubscribe = consent.subscribe(delivery.updateConsent);

  try {
    await delivery.tick(idleSource);
    expect(delivery.status()).toMatchObject({
      state: "held",
      queuedReports: 1,
      lastReportHour: null,
    });
    expect(server.registrations).toEqual([]);
    expect(server.received).toEqual([]);
    expect(await delivery.ids()).toEqual({ ids: [] });
    const preview = delivery.lastReport(true);

    if (preview === null) throw new Error("expected a persisted Report");

    expect(preview).toMatchObject({
      hour: toUtcHour(start - HOUR_MS),
      sentAt: null,
      report: { kind: "heartbeat", installationId: "(assigned on first send)" },
    });
    expect(delivery.lastReport(false)?.report).toEqual({
      ...Schema.decodeUnknownSync(Schema.JsonObject)(preview.report),
      installationId: "(shown on your computer)",
    });

    settings.set(PRODUCT_TELEMETRY_SETTING_KEY, dismissed);
    now += HOUR_MS;
    await delivery.tick(idleSource);
    expect(delivery.status()).toMatchObject({
      state: "sending",
      queuedReports: 0,
      lastReportHour: toUtcHour(start - HOUR_MS),
    });
    const sentPreview = delivery.lastReport(true);
    expect(sentPreview).toMatchObject({ sentAt: new Date(now).toISOString() });
    expect(server.registrations).toHaveLength(1);
    const sentJson = Schema.decodeUnknownSync(Schema.JsonObject)(server.received[0]?.report);
    expect(sentJson).toEqual(Schema.decodeUnknownSync(Schema.JsonObject)(sentPreview?.report));
    expect(sentJson).toEqual({
      ...Schema.decodeUnknownSync(Schema.JsonObject)(preview.report),
      installationId: server.registrations[0]!.installationId,
    });
    const identityPath = join(root, "telemetry", "identity.json");

    if (process.platform !== "win32") expect(statSync(identityPath).mode & 0o777).toBe(0o600);

    const reopened = createDelivery(options, consent.current());
    now = start + 23 * HOUR_MS;
    await reopened.tick(idleSource);
    expect(server.received).toHaveLength(1);
    now += HOUR_MS;
    await reopened.tick(idleSource);
    expect(server.registrations).toHaveLength(1);
    expect(server.received.map(({ report }) => report.hour)).toEqual([
      toUtcHour(start - HOUR_MS),
      toUtcHour(now - HOUR_MS),
    ]);

    const oldId = (await reopened.ids()).ids[0]?.installationId;
    const reset = await reopened.reset();
    const newId = reset.ids[0]?.installationId;

    if (oldId === undefined || newId === undefined)
      throw new Error("expected Installation IDs on both sides of reset");
    expect(reset.ids).toHaveLength(1);
    expect(newId).not.toBe(oldId);
    expect(reopened.lastReport(true)).toBeNull();
    now += HOUR_MS;
    await reopened.tick(idleSource);
    expect(server.registrations.map((registration) => registration.installationId)).toEqual([
      oldId,
      newId,
    ]);
  } finally {
    unsubscribe();
    await server.close();
  }
}, 20_000);

test("an ambiguous Report backs off on its own while later hours still drain", async () => {
  const replies = Array.from(
    { length: 2 },
    () => new Response(null, { status: 503, headers: { "retry-after": "7200" } })
  );

  const server = ingest(replies);
  let now = start;

  const delivery = createDelivery(
    { ...server, queuePath: join(tempDir(), "reports.json"), now: () => now },
    resolveConsent(dismissed, {}, build)
  );

  const first = toUtcHour(start - HOUR_MS);
  const seen = () => server.received.map(({ report }) => report.hour);

  try {
    await delivery.tick(activeSource);
    expect(seen()).toEqual([first]);
    const anotherHour = toUtcHour(start);

    now += HOUR_MS;
    replies.splice(0, 0, new Response(null, { status: 204 }));
    await delivery.tick(activeSource);
    expect(seen()).toEqual([first, anotherHour]);
    expect(delivery.status()).toMatchObject({ queuedReports: 1, lastReportHour: anotherHour });

    now += HOUR_MS;
    await delivery.tick(activeSource);
    expect(seen()).toEqual([first, anotherHour, first, toUtcHour(now - HOUR_MS)]);
    expect(delivery.status()).toMatchObject({ queuedReports: 1 });
    expect(server.received[2]?.report).toEqual(server.received[0]?.report);
  } finally {
    await server.close();
  }
}, 20_000);

test("backs off, re-registers if ingest lost the ID, and discards the queue on opt-out", async () => {
  const replies: Array<Response> = [
    new Response(null, { status: 429, headers: { "retry-after": "7200" } }),
  ];

  const server = ingest(replies);
  const queuePath = join(tempDir(), "reports.json");
  let now = start;

  const delivery = createDelivery(
    { ...server, queuePath, now: () => now },
    resolveConsent(dismissed, {}, build)
  );

  try {
    await delivery.tick(activeSource);
    expect(delivery.status().queuedReports).toBe(1);
    expect(server.received[0]?.report).toHaveProperty("errors", [
      { tag: "harness-timeout", count: 2 },
    ]);
    expect(server.received[0]?.report).not.toHaveProperty("cpuProfileId");
    now += HOUR_MS;
    await delivery.tick(activeSource);
    expect(server.received).toHaveLength(1);
    now += HOUR_MS;
    await delivery.tick(undefined);
    expect(server.received).toHaveLength(3);
    expect(server.registrations).toHaveLength(1);

    replies.push(
      Response.json({ code: "not_registered", error: "Register before sending." }, { status: 401 })
    );
    now += HOUR_MS;
    await delivery.tick(activeSource);
    expect(delivery.status().queuedReports).toBe(1);
    now += HOUR_MS;
    await delivery.tick(undefined);
    expect(server.registrations).toHaveLength(2);
    expect(server.received).toHaveLength(5);

    delivery.updateConsent(resolveConsent(DEFAULT_PRODUCT_TELEMETRY_SETTINGS, {}, build));
    await delivery.tick(activeSource);
    expect(delivery.status().queuedReports).toBe(1);
    delivery.updateConsent(resolveConsent(disabled, {}, build));
    expect(await Bun.file(queuePath).exists()).toBe(false);
    expect(delivery.lastReport(true)).toBeNull();
    delivery.updateConsent(resolveConsent(dismissed, {}, build));
    await delivery.tick(undefined);
    expect(server.received).toHaveLength(5);
  } finally {
    await server.close();
  }
}, 20_000);

test("a profile-only sender strips Usage Metrics and does not attach the same persisted pointer twice", async () => {
  const server = ingest();
  const queuePath = join(tempDir(), "reports.json");
  const consent = resolveConsent({ ...disabled, crashReports: true, cpuProfiles: true }, {}, build);
  let now = start;
  const options = { ...server, queuePath, now: () => now };
  const profileId = ProfileId.make("a".repeat(32));
  const acknowledged: Array<ProfileId> = [];

  const source = {
    collect: async (at: number): Promise<ReadonlyArray<ReportDraft>> =>
      (await activeSource.collect(at)).map((draft) =>
        draft.kind === "hourly"
          ? {
              ...draft,
              environment: { ...draft.environment, hostCountBucket: "4-7" },
              storeSizeMb: 12,
              cpuProfileId: profileId,
            }
          : draft
      ),
    onProfileQueued: (id: ProfileId) => acknowledged.push(id),
  };

  try {
    await createDelivery(options, consent).tick(source);
    expect(acknowledged).toEqual([profileId]);
    expect(server.received[0]?.report).toMatchObject({
      cpuProfileId: profileId,
      usage: [],
      errors: [],
      features: [],
      histograms: {},
      environment: { harnesses: [] },
    });
    expect(server.received[0]?.report).not.toHaveProperty("environment.hostCountBucket");
    expect(server.received[0]?.report).not.toHaveProperty("storeSizeMb");

    // A restarted source may still present the pointer if it died before clearing it.
    now += HOUR_MS;
    await createDelivery(options, consent).tick(source);
    expect(acknowledged).toEqual([profileId, profileId]);
    expect(server.received).toHaveLength(1);
  } finally {
    await server.close();
  }
}, 20_000);
