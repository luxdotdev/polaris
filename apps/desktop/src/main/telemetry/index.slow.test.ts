import { afterAll, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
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
import { AppVersion, ProfileId, toUtcHour } from "@polaris/telemetry/schema";
import { reportQueue } from "@polaris/telemetry/send";
import { Schema } from "effect";
import type { ClientTelemetryBatch } from "../../shared/telemetryContract.ts";
import { clientTelemetryBuild } from "./consent.ts";
import { createDesktopSenderIdentity } from "./identity.ts";
import { createClientTelemetry } from "./index.ts";
import { emptyClientDraft } from "./reportDraft.ts";

// Minting an Installation ID solves a random 17-bit proof of work, which can take seconds.
setDefaultTimeout(60_000);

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

  const state = { down: false };

  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (state.down) return new Response(null, { status: 503 });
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
    set down(value: boolean) {
      state.down = value;
    },
    urls: {
      registrationUrl: new URL("/register", server.url).href,
      reportUrl: new URL("/reports", server.url).href,
    },
    close: () => server.stop(true),
  };
};

const setup = (env: Record<string, string> = {}, version = "0.14.0", dir = tempDir()) => {
  const fake = ingest();
  let now = start;
  let settings: ProductTelemetrySettings | undefined;
  let keychain: string | undefined;

  const telemetry = createClientTelemetry({
    dir,
    settings: () => settings,
    preexisting: false,
    env,
    build: clientTelemetryBuild(version, true),
    version,
    identity: createDesktopSenderIdentity(
      dir,
      {
        read: async () => keychain,
        write: async (body) => {
          keychain = body;
        },
      },
      () => now
    ),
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
    await t.telemetry.record(batch);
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
    await t.telemetry.record(batch);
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
    t.choose(dismissed);
    await t.telemetry.record(batch);
    t.advance(HOUR);
    await t.telemetry.tick();
    const before = (await t.telemetry.installationIds()).ids[0]?.installationId;

    expect(t.fake.received.map((e): string => e.identity.installationId)).toEqual([before ?? ""]);

    t.fake.down = true;
    await t.telemetry.record(batch);
    t.advance(HOUR);
    await t.telemetry.tick();
    expect(await t.telemetry.status()).toMatchObject({ queuedReports: 1 });

    const after = (await t.telemetry.resetInstallationIds()).ids[0]?.installationId;

    expect(before).toMatch(/^[0-9a-f]{32}$/);
    expect(after).toMatch(/^[0-9a-f]{32}$/);
    expect(after).not.toBe(before);
    expect(await t.telemetry.status()).toMatchObject({ queuedReports: 0 });
    expect(await t.telemetry.lastReport()).toBeNull();

    t.fake.down = false;
    await t.telemetry.record(batch);
    t.advance(HOUR);
    await t.telemetry.tick();
    expect(t.fake.received.map((e): string => e.identity.installationId)).toEqual([
      before ?? "",
      after ?? "",
    ]);
  } finally {
    t.done();
  }
});

test("turning usage metrics off discards what was held and stops collecting", async () => {
  const t = setup();

  try {
    await t.telemetry.record(batch);
    t.advance(HOUR);
    await t.telemetry.tick();
    t.choose({ ...dismissed, explicit: true, usageMetrics: false, crashReports: false });

    await t.telemetry.record(batch);
    t.advance(HOUR);
    await t.telemetry.tick();

    expect(await t.telemetry.status()).toMatchObject({ state: "off", reason: "user-disabled" });
    expect(existsSync(join(t.dir, "reports.json"))).toBe(false);
    expect(t.fake.received).toEqual([]);
  } finally {
    t.done();
  }
});

test("a tier withdrawn before the sender has loaded leaves the queue, and the rest stays", async () => {
  const dir = tempDir();
  const queuePath = join(dir, "reports.json");
  const cpuProfileId = ProfileId.make("a".repeat(32));

  const report = {
    ...emptyClientDraft(toUtcHour(start - HOUR), {
      appVersion: AppVersion.make("0.14.0"),
      channel: "stable",
      environment: { os: "darwin", arch: "arm64", performanceClass: "high", harnesses: [] },
    }),
    features: [{ feature: "review" as const, count: 2 }],
    errors: [{ tag: "harness-timeout" as const, count: 1 }],
    cpuProfileId,
  };

  reportQueue(queuePath).enqueue(report, start);
  const { size } = statSync(queuePath);
  const t = setup({}, "0.14.0", dir);
  const all = { ...dismissed, explicit: true, noticeDismissedAt: null, cpuProfiles: true };

  try {
    t.choose(all);
    // Off and on again before the sender's import resolves: the withdrawal still counts.
    t.choose({ ...all, crashReports: false });
    t.choose(all);

    // By size: on Windows, the file can't be replaced while a poll has it open to read.
    while (existsSync(queuePath) && statSync(queuePath).size === size) await Bun.sleep(1);

    expect(reportQueue(queuePath).read(start).reports).toEqual([{ ...report, errors: [] }]);
  } finally {
    t.done();
  }
});

test.each([
  [{ DO_NOT_TRACK: "1" }, "do-not-track"],
  [{ POLARIS_TELEMETRY: "no" }, "env-disabled"],
] as const)("%o locks the app off: nothing collected, written or sent", async (env, reason) => {
  const t = setup(env);

  try {
    t.choose(dismissed);
    await t.telemetry.record(batch);
    await t.telemetry.startup(900);
    t.advance(HOUR);
    await t.telemetry.tick();

    expect(await t.telemetry.status()).toMatchObject({
      state: "off",
      reason,
      lockedOff: true,
    });
    expect(await t.telemetry.installationIds()).toEqual({ ids: [] });
    expect(readdirSync(t.dir)).toEqual([]);
    expect(t.fake.received).toEqual([]);
  } finally {
    t.done();
  }
});

test("a build without a release version reports nothing, and its tick doesn't fail", async () => {
  const t = setup({}, "0.14.0-beta.1");
  const warn = spyOn(console, "warn");

  try {
    t.choose(dismissed);
    await t.telemetry.record(batch);
    t.advance(HOUR);
    await t.telemetry.tick();

    expect(await t.telemetry.status()).toMatchObject({ state: "sending", queuedReports: 0 });
    expect(t.fake.received).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
  } finally {
    warn.mockRestore();
    t.done();
  }
});
