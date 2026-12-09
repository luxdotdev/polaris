import { afterAll, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_PRODUCT_TELEMETRY_SETTINGS,
  type ProductTelemetrySettings,
} from "@polaris/protocol";
import {
  decodeSignedTelemetryEnvelope,
  InstallationIdentityPublic,
  verifyEnvelope,
  verifyIdentity,
} from "@polaris/telemetry/identity";
import { Schema } from "effect";
import type { ClientTelemetryBatch } from "../../shared/telemetryContract.ts";
import { clientTelemetryBuild } from "./consent.ts";
import { createClientTelemetry } from "./index.ts";

const dirs: Array<string> = [];

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "polaris-client-telemetry-"));
  dirs.push(dir);

  return dir;
};

const HOUR = 3_600_000;

const start = Date.parse("2026-12-01T12:10:00Z");

const batch: ClientTelemetryBatch = {
  workspaceSwitchMs: [42, 180],
  longFrames: [60],
  longTasks: 3,
  features: [{ feature: "review", count: 2 }],
  milestones: ["first-host", "installed"],
  hostCount: 2,
};

const ingest = () => {
  const registrations: Array<InstallationIdentityPublic> = [];
  const received: Array<ReturnType<typeof decodeSignedTelemetryEnvelope>> = [];
  const decodeRegistration = Schema.decodeUnknownSync(InstallationIdentityPublic);

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const payload = await request.json();

      if (new URL(request.url).pathname === "/register") {
        const registration = decodeRegistration(payload);

        if (!verifyIdentity(registration)) return new Response(null, { status: 422 });
        registrations.push(registration);

        return new Response(null, { status: 204 });
      }

      if (!verifyEnvelope(payload)) return new Response(null, { status: 401 });
      received.push(decodeSignedTelemetryEnvelope(payload));

      return new Response(null, { status: 204 });
    },
  });

  return {
    registrations,
    received,
    urls: {
      registrationUrl: new URL("/register", server.url).href,
      reportUrl: new URL("/reports", server.url).href,
    },
    close: () => server.stop(true),
  };
};

const setup = (env: Record<string, string> = {}) => {
  const dir = tempDir();
  const fake = ingest();
  let now = start;
  let settings: ProductTelemetrySettings | undefined;
  let keychain: string | undefined;

  const telemetry = createClientTelemetry({
    dir,
    settings: () => settings,
    preexisting: false,
    env,
    build: clientTelemetryBuild("0.14.0", true),
    version: "0.14.0",
    identity: {
      read: async () => keychain,
      write: async (body) => {
        keychain = body;
      },
    },
    environment: () => ({ os: "darwin", arch: "arm64", performanceClass: "high", harnesses: [] }),
    memoryMb: () => 300,
    refreshHz: () => 120,
    now: () => now,
    jitterMs: 0,
    delivery: fake.urls,
  });

  return {
    dir,
    fake,
    telemetry,
    keychain: () => keychain,
    advance: (ms: number) => {
      now += ms;
    },
    choose: (next: ProductTelemetrySettings) => {
      settings = next;
      telemetry.consentChanged();
    },
    done: () => {
      telemetry.stop();
      void fake.close();
    },
  };
};

const dismissed = {
  ...DEFAULT_PRODUCT_TELEMETRY_SETTINGS,
  noticeDismissedAt: "2026-12-01T12:30:00Z",
};

test("held until the notice is dismissed, then a verified client Report reaches ingest", async () => {
  const t = setup();

  try {
    t.telemetry.record(batch);
    t.advance(HOUR);
    await t.telemetry.tick();

    expect(t.fake.received).toEqual([]);
    expect(await t.telemetry.status()).toMatchObject({ state: "held", queuedReports: 1 });

    t.choose(dismissed);
    await t.telemetry.tick();

    expect(t.fake.registrations).toHaveLength(1);
    expect(t.fake.received).toHaveLength(1);
    const [envelope] = t.fake.received;
    const ids = (await t.telemetry.installationIds()).ids;

    expect(ids).toEqual([
      expect.objectContaining({
        processKind: "client",
        installationId: envelope?.identity.installationId,
      }),
    ]);
    expect(t.keychain()).toContain(envelope?.identity.installationId);
    expect(readdirSync(t.dir).some((name) => name.includes("identity"))).toBe(false);
    expect(envelope?.report).toMatchObject({
      kind: "hourly",
      processKind: "client",
      hour: "2026-12-01T12:00:00Z",
      installationId: envelope?.identity.installationId,
      onboarding: ["installed", "first-host"],
      features: [{ feature: "review", count: 2 }],
      longTasks: 3,
      droppedFrames: 7,
      environment: { hostCountBucket: "2-3" },
      histograms: {
        workspaceSwitchMs: { counts: [0, 0, 1, 0, 0, 0, 1, 0, 0, 0] },
        memoryMb: { counts: [0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0] },
      },
    });
    expect(await t.telemetry.status()).toMatchObject({
      state: "sending",
      lastReportHour: "2026-12-01T12:00:00Z",
      queuedReports: 0,
    });

    // The next active hour carries no milestone again.
    t.telemetry.record(batch);
    t.advance(HOUR);
    await t.telemetry.tick();
    expect(t.fake.received.map((e) => e.report.kind === "hourly" && e.report.onboarding)).toEqual([
      ["installed", "first-host"],
      [],
    ]);
  } finally {
    t.done();
  }
});

test("reset gives the client a new Installation ID and drops queued Reports", async () => {
  const t = setup();

  try {
    t.telemetry.record(batch);
    t.advance(HOUR);
    await t.telemetry.tick();
    const before = (await t.telemetry.installationIds()).ids[0]?.installationId;

    const after = (await t.telemetry.resetInstallationIds()).ids[0]?.installationId;

    expect(before).toMatch(/^[0-9a-f]{32}$/);
    expect(after).toMatch(/^[0-9a-f]{32}$/);
    expect(after).not.toBe(before);
    expect(await t.telemetry.status()).toMatchObject({ queuedReports: 0 });
    expect(await t.telemetry.lastReport()).toBeNull();

    t.choose(dismissed);
    t.telemetry.record(batch);
    t.advance(HOUR);
    await t.telemetry.tick();
    expect(t.fake.received.map((e): string => e.identity.installationId)).toEqual([after ?? ""]);
  } finally {
    t.done();
  }
});

test("turning usage metrics off discards what was held and stops collecting", async () => {
  const t = setup();

  try {
    t.telemetry.record(batch);
    t.advance(HOUR);
    await t.telemetry.tick();
    t.choose({ ...dismissed, explicit: true, usageMetrics: false, crashReports: false });

    t.telemetry.record(batch);
    t.advance(HOUR);
    await t.telemetry.tick();

    expect(await t.telemetry.status()).toMatchObject({ state: "off", reason: "user-disabled" });
    expect(existsSync(join(t.dir, "reports.json"))).toBe(false);
    expect(t.fake.received).toEqual([]);
  } finally {
    t.done();
  }
});

test("DO_NOT_TRACK locks the app off: nothing collected, written or sent", async () => {
  const t = setup({ DO_NOT_TRACK: "1" });

  try {
    t.choose(dismissed);
    t.telemetry.record(batch);
    t.telemetry.startup(900);
    t.advance(HOUR);
    await t.telemetry.tick();

    expect(await t.telemetry.status()).toMatchObject({
      state: "off",
      reason: "do-not-track",
      lockedOff: true,
    });
    expect(await t.telemetry.installationIds()).toEqual({ ids: [] });
    expect(readdirSync(t.dir)).toEqual([]);
    expect(t.fake.received).toEqual([]);
  } finally {
    t.done();
  }
});
