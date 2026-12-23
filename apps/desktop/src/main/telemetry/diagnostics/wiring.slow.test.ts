import { expect, setDefaultTimeout, test } from "bun:test";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_PRODUCT_TELEMETRY_SETTINGS } from "@polaris/protocol";
import {
  InstallationIdentityPublic,
  decodeSignedTelemetryEnvelope,
} from "@polaris/telemetry/identity";
import { ProfileUpload, SignedCrashReport, toUtcHour } from "@polaris/telemetry";
import { Schema, Tracer } from "effect";
import type { ClientTelemetryBatch } from "../../../shared/telemetryContract.ts";
import type { InternetFetch } from "../../net.ts";
import type { Settings } from "../../settings.ts";
import { clientTelemetryBuild } from "../consent.ts";
import { createDesktopSenderIdentity } from "../identity.ts";
import { createClientTelemetry } from "../index.ts";
import { startDesktopDiagnostics, type ElectronDiagnosticsApp } from "./electron.ts";
import type { DesktopProfileCaptureFn, DesktopProfileResult } from "./profile.ts";

// Minting an Installation ID solves a random 17-bit proof of work, which can take seconds.
setDefaultTimeout(60_000);

const START = Date.parse("2026-12-09T15:10:00Z");

const HOUR = 3_600_000;

const REPORT_URL = "https://test.invalid/reports";

const enabled = {
  ...DEFAULT_PRODUCT_TELEMETRY_SETTINGS,
  explicit: true,
  usageMetrics: true,
  crashReports: true,
  cpuProfiles: true,
  noticeDismissedAt: new Date(START).toISOString(),
};

const profile: DesktopProfileCaptureFn = async () => ({
  startTime: 0,
  endTime: 100,
  samples: [1],
  timeDeltas: [100],
  nodes: [{ id: 1, callFrame: { functionName: "(root)", url: "", lineNumber: -1 } }],
});

const measured: ClientTelemetryBatch = {
  workspaceSwitchMs: [88, 160],
  longFrames: [],
  longTasks: 0,
  features: [{ feature: "review", count: 1 }],
  milestones: [],
  hostCount: 4,
};

const fixture = (request: InternetFetch, settings: Settings, captureProfile = profile) => {
  const userData = mkdtempSync(join(tmpdir(), "polaris-desktop-df4-"));
  const dir = join(userData, "telemetry");
  const obsolete = join(dir, "identity.json");
  mkdirSync(dir);
  writeFileSync(obsolete, "legacy plaintext identity");
  const events = new EventEmitter();
  const processTarget = new EventEmitter();
  let value: string | undefined;
  let now = START;
  let writes = 0;

  const app: ElectronDiagnosticsApp = {
    isPackaged: true,
    getVersion: () => "0.14.0",
    getPath: () => join(userData, "logs"),
    once: (event, listener) => {
      events.once(event, listener);

      return app;
    },
  };

  const identity = createDesktopSenderIdentity(
    dir,
    {
      read: async () => value,
      write: async (body) => {
        value = body;
        writes += 1;
      },
    },
    () => now
  );

  const input = {
    app,
    userData,
    identity,
    dev: false,
    settings,
    request,
    captureProfile,
    processTarget,
    env: {},
    tracer: Tracer.nativeTracer,
    now: () => now,
  };

  const { diagnostics, syncSettings } = startDesktopDiagnostics(input);

  return {
    input,
    dir,
    obsolete,
    identity,
    diagnostics,
    processTarget,
    syncSettings,
    advance: () => {
      now += HOUR;
    },
    writes: () => writes,
    close: () => {
      events.emit("will-quit");
      rmSync(userData, { recursive: true, force: true });
    },
  };
};

const decodeRegistration = Schema.decodeUnknownSync(InstallationIdentityPublic);

const decodeProfile = Schema.decodeUnknownSync(ProfileUpload);

const decodeCrash = Schema.decodeUnknownSync(SignedCrashReport);

const ingest = () => {
  const registrations: Array<InstallationIdentityPublic> = [];
  const profiles: Array<typeof ProfileUpload.Type> = [];
  const crashes: Array<typeof SignedCrashReport.Type> = [];
  const reports: Array<ReturnType<typeof decodeSignedTelemetryEnvelope>> = [];

  const request: InternetFetch = async (url, init) => {
    if (init?.method === "PUT") return new Response(null, { status: 200 });
    const path = new URL(url).pathname;
    const body = await new Request(url, init).json();

    if (path.endsWith("/register")) registrations.push(decodeRegistration(body));
    else if (path.endsWith("/profiles")) {
      profiles.push(decodeProfile(body));

      return Response.json({ url: "https://test.invalid/upload", headers: {} });
    } else if (path.endsWith("/crashes")) crashes.push(decodeCrash(body));
    else if (url === REPORT_URL) reports.push(decodeSignedTelemetryEnvelope(body));
    else return new Response(null, { status: 404 });

    return new Response(null, { status: 204 });
  };

  return { request, registrations, profiles, crashes, reports };
};

test.each([true, false])(
  "a measured batch links one uploaded CPU Profile with usage consent %p",
  async (usageMetrics) => {
    const server = ingest();
    const productTelemetry = { ...enabled, usageMetrics };
    const done = Promise.withResolvers<DesktopProfileResult>();
    const t = fixture(server.request, { productTelemetry });

    const telemetry = createClientTelemetry({
      settings: () => productTelemetry,
      dir: t.dir,
      build: clientTelemetryBuild("0.14.0", true),
      version: "0.14.0",
      preexisting: true,
      env: {},
      identity: t.identity,
      diagnostics: {
        ...t.diagnostics,
        reportBudgetBreach: (sample) => {
          const capture = t.diagnostics.reportBudgetBreach(sample);
          void capture.then(done.resolve, done.reject);

          return capture;
        },
      },
      environment: () => ({ os: "darwin", arch: "arm64", performanceClass: "high", harnesses: [] }),
      memoryMb: () => 300,
      refreshHz: () => 120,
      delivery: { request: server.request, reportUrl: REPORT_URL },
      now: t.input.now,
    });

    try {
      await t.diagnostics.flushCrashes();
      expect(existsSync(t.obsolete)).toBe(false);
      await telemetry.record(measured);
      const result = await done.promise;
      expect(result.status).toBe("uploaded");

      if (result.status !== "uploaded") throw new Error("Expected a successful Profile PUT");
      t.processTarget.emit(
        "uncaughtExceptionMonitor",
        new Error("private crash message"),
        "uncaughtException"
      );
      await telemetry.tick();
      expect(server.reports).toHaveLength(0);
      t.advance();
      await telemetry.tick();

      const [report] = server.reports;
      expect(report?.report).toMatchObject({
        kind: "hourly",
        cpuProfileId: result.profileId,
        hour: toUtcHour(START),
        features: usageMetrics ? measured.features : [],
        histograms: usageMetrics
          ? { workspaceSwitchMs: { counts: [0, 0, 0, 0, 1, 0, 1, 0, 0, 0] } }
          : {},
      });
      expect(server.registrations).toHaveLength(1);
      expect(server.profiles).toHaveLength(1);
      expect(server.crashes).toHaveLength(1);
      const id = report?.identity.installationId;
      expect(server.profiles[0]?.identity.installationId).toBe(id);
      expect(server.crashes[0]?.identity.installationId).toBe(id);
      expect(t.writes()).toBe(1);
      expect(await t.diagnostics.peekProfileForReport(toUtcHour(START))).toBeNull();
      t.advance();
      await telemetry.tick();
      expect(server.reports).toHaveLength(1);

      writeFileSync(t.obsolete, "legacy file copied in after startup");
      const reset = await telemetry.resetInstallationIds();
      expect(reset.ids[0]?.installationId).not.toBe(id);
      expect(existsSync(t.obsolete)).toBe(false);
      expect(existsSync(join(t.dir, "profile-day"))).toBe(false);
    } finally {
      telemetry.stop();
      t.close();
    }
  }
);

test("a pending Profile survives restart until a valid report hour acknowledges it", async () => {
  const t = fixture(ingest().request, { productTelemetry: { ...enabled, crashReports: false } });

  try {
    const result = await t.diagnostics.reportBudgetBreach({
      metric: "frame-budget",
      observedMs: 60,
    });

    if (result.status !== "uploaded") throw new Error("Expected a successful Profile PUT");
    t.diagnostics.dispose();

    const restarted = startDesktopDiagnostics(t.input).diagnostics;

    expect(await restarted.peekProfileForReport(toUtcHour(START - HOUR))).toBeNull();
    expect(await restarted.peekProfileForReport(toUtcHour(START + HOUR))).toBe(result.profileId);
    expect(await restarted.peekProfileForReport(toUtcHour(START + HOUR))).toBe(result.profileId);
    restarted.profileQueued(result.profileId);
    restarted.dispose();

    expect(
      await startDesktopDiagnostics(t.input).diagnostics.peekProfileForReport(
        toUtcHour(START + HOUR)
      )
    ).toBeNull();
  } finally {
    t.close();
  }
});

test("reset and rapid consent changes discard a breach waiting for the lazy profiler", async () => {
  const settings = { productTelemetry: { ...enabled, usageMetrics: false, crashReports: false } };
  let captured = 0;

  const t = fixture(ingest().request, settings, async () => {
    captured += 1;

    return null;
  });

  try {
    const sample = { metric: "workspace-switch", observedMs: 170 } as const;
    const first = t.diagnostics.reportBudgetBreach(sample);
    t.diagnostics.reset();
    expect(await first).toEqual({ status: "skipped", reason: "aborted" });

    const second = t.diagnostics.reportBudgetBreach(sample);
    t.syncSettings({ productTelemetry: { ...settings.productTelemetry, cpuProfiles: false } });
    t.syncSettings(settings);
    expect(await second).toEqual({ status: "skipped", reason: "aborted" });
    expect(captured).toBe(0);
    expect(existsSync(join(t.dir, "profile-day"))).toBe(false);
  } finally {
    t.close();
  }
});

test("a Profile PUT that reports success after reset cannot restore the pending ID or day file", async () => {
  const server = ingest();
  const entered = Promise.withResolvers<AbortSignal | null | undefined>();
  const result = Promise.withResolvers<Response>();

  const t = fixture(
    async (url, init) => {
      if (init?.method !== "PUT") return server.request(url, init);
      entered.resolve(init.signal);

      return result.promise;
    },
    { productTelemetry: { ...enabled, crashReports: false } }
  );

  try {
    const upload = t.diagnostics.reportBudgetBreach({ metric: "frame-budget", observedMs: 60 });
    const signal = await entered.promise;
    expect(existsSync(join(t.dir, "profile-day"))).toBe(true);
    t.diagnostics.reset();
    expect(signal?.aborted).toBe(true);
    result.resolve(new Response(null, { status: 200 }));
    expect(await upload).toEqual({ status: "skipped", reason: "aborted" });
    expect(await t.diagnostics.peekProfileForReport(toUtcHour(START))).toBeNull();
    expect(existsSync(join(t.dir, "profile-day"))).toBe(false);
  } finally {
    t.close();
  }
});

test.each(["uncaughtException", "unhandledRejection"])(
  "Node %s stays fatal and queues a scrubbed report synchronously",
  (origin) => {
    const dir = mkdtempSync(join(tmpdir(), "polaris-desktop-fatal-"));

    const script = `
    const { startDesktopDiagnostics } = await import("./src/main/telemetry/diagnostics/electron.ts");
    const { createDesktopSenderIdentity } = await import("./src/main/telemetry/identity.ts");
    const { Tracer } = await import("effect");
    const userData = ${JSON.stringify(dir)};
    const app = { isPackaged: true, getVersion: () => "0.14.0", getPath: () => userData, once: () => app };
    const settings = { productTelemetry: ${JSON.stringify(enabled)} };
    const wired = startDesktopDiagnostics({
      app, userData, settings: { productTelemetry: { ...settings.productTelemetry, noticeDismissedAt: null } },
      identity: createDesktopSenderIdentity(userData + "/telemetry", {
        read: async () => undefined,
        write: async () => { throw new Error("fatal monitoring should not mint keys"); },
      }),
      dev: false, tracer: Tracer.nativeTracer, env: {}, request: async () => { throw new Error("unexpected fetch"); },
    });
    const count = () => process.listenerCount("uncaughtExceptionMonitor");
    console.log(count());
    wired.syncSettings(settings);
    await wired.diagnostics.flushCrashes();
    console.log(count(), process.listenerCount("uncaughtException"), process.listenerCount("unhandledRejection"));
    wired.syncSettings({ productTelemetry: { ...settings.productTelemetry, crashReports: false } });
    console.log(count());
    wired.syncSettings(settings);
    await wired.diagnostics.flushCrashes();
    console.log(count());
    const error = new Error("private message /Users/private-host/project/secret.ts");
    setImmediate(() => {
      if (${JSON.stringify(origin)} === "unhandledRejection") void Promise.reject(error);
      else throw error;
    });
  `;

    try {
      const result = Bun.spawnSync(["node", "--input-type=module", "-e", script], {
        cwd: join(import.meta.dir, "../../../.."),
        env: { ...process.env, NODE_OPTIONS: "" },
        stdout: "pipe",
        stderr: "pipe",
      });

      expect(result.exitCode).toBe(1);
      expect(result.stderr.toString()).toContain("private message");
      expect(result.stdout.toString().trim()).toBe("0\n1 0 0\n0\n1");
      const queued = readFileSync(join(dir, "telemetry", "crashes.json"), "utf8");
      expect(queued).not.toContain("private-host");
      expect(queued).toContain(
        origin === "uncaughtException" ? "crash-uncaught" : "crash-unhandled-rejection"
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
);
