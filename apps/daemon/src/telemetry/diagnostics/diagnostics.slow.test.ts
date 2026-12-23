import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import {
  CommandId,
  DomainEvent,
  ReplyStats,
  SessionId,
  TurnId,
  TurnItem,
  DEFAULT_PRODUCT_TELEMETRY_SETTINGS,
  PRODUCT_TELEMETRY_SETTING_KEY,
} from "@polaris/protocol";
import {
  PROFILE_CONTENT_TYPE,
  PROFILE_MAX_TTL_SECONDS,
  ProfileUpload,
  SignedCrashReport,
  TELEMETRY_CRASH_UPLOAD_URL,
  TELEMETRY_INGEST_URL,
  decodeSignedTelemetryEnvelope,
  verifyEnvelope,
  checkPlausible,
  TELEMETRY_PROFILE_UPLOAD_URL,
  TELEMETRY_REGISTER_URL,
  crashSigningBytes,
  profileSigningBytes,
  resolveConsent,
  toUtcHour,
} from "@polaris/telemetry";
import {
  InstallationIdentityPublic,
  verifyIdentity,
  verifySignatures,
} from "@polaris/telemetry/identity";
import type { TelemetryFetch } from "@polaris/telemetry/send";
import { Effect, Layer, Schema } from "effect";
import { TestClock } from "effect/testing";
import { EventStore } from "../../store/EventStore.ts";
import { DaemonTelemetry, daemonTelemetryWithDiagnostics } from "../send/index.ts";
import { tempDir } from "../../platform/tempDir.testing.ts";
import { hostSettings } from "../../settings/index.ts";
import { parseProfile } from "../../traces/profiles/parser.ts";
import { makeSession, makeTurn } from "../rollup/rollup.testing.ts";
import { daemonTelemetryBuild } from "../consent/index.ts";
import {
  captureInspectorCpuProfile,
  createDaemonDiagnostics,
  DaemonDiagnostics,
  daemonDiagnosticsLayer,
  installProcessCrashHooks,
  scrubCpuProfile,
  type RawCpuProfile,
  type ProfileBreachResult,
} from "./index.ts";

const START = Date.parse("2026-12-09T14:15:00Z");

const DAY_MS = 24 * 60 * 60 * 1_000;

const VERSION = "0.14.0";

const STABLE_BUILD = daemonTelemetryBuild(VERSION, true);

const NIGHTLY_BUILD = daemonTelemetryBuild("0.15.0-nightly.20261209", true);

const DISMISSED = {
  ...DEFAULT_PRODUCT_TELEMETRY_SETTINGS,
  noticeDismissedAt: new Date(START).toISOString(),
};

const DISABLED_CRASHES = {
  ...DISMISSED,
  explicit: true,
  usageMetrics: true,
  crashReports: false,
  cpuProfiles: false,
};

const decodeReg = Schema.decodeUnknownSync(Schema.fromJsonString(InstallationIdentityPublic), {
  onExcessProperty: "error",
});

const decodeCrash = Schema.decodeUnknownSync(Schema.fromJsonString(SignedCrashReport), {
  onExcessProperty: "error",
});

const decodeProfileReq = Schema.decodeUnknownSync(Schema.fromJsonString(ProfileUpload), {
  onExcessProperty: "error",
});

const sampleRawProfile = (secretTag = "alice-secret"): RawCpuProfile => ({
  startTime: 100_000,
  endTime: 150_000,
  samples: [2, 3],
  timeDeltas: [25_000, 25_000],
  nodes: [
    {
      id: 1,
      callFrame: {
        functionName: "(root)",
        scriptId: "0",
        url: "",
        lineNumber: -1,
        columnNumber: -1,
      },
      children: [2, 3],
    },
    {
      id: 2,
      callFrame: {
        functionName: "runTurn",
        scriptId: "1",
        url: new URL("../rollup/accumulator.ts", import.meta.url).href,
        lineNumber: 44,
        columnNumber: 8,
      },
      hitCount: 1,
    },
    {
      id: 3,
      callFrame: {
        functionName: "privatePlugin",
        scriptId: "2",
        url: `/Users/${secretTag}/private-project/plugin.ts`,
        lineNumber: 7,
        columnNumber: 2,
      },
      hitCount: 1,
    },
  ],
});

interface UploadedBlob {
  readonly key: string;
  readonly headers: Record<string, string>;
  readonly bytes: Uint8Array;
  readonly sha256Hex: string;
  readonly gunzippedText: string;
}

const fakeServer = (options?: {
  readonly getNow?: () => number;
  readonly crashResponses?: Array<Response>;
  readonly putStatus?: number;
}) => {
  const getNow = options?.getNow ?? (() => START);
  const crashResponses = options?.crashResponses ?? [];
  const registerPath = new URL(TELEMETRY_REGISTER_URL).pathname;
  const crashPath = new URL(TELEMETRY_CRASH_UPLOAD_URL).pathname;
  const reportPath = new URL(TELEMETRY_INGEST_URL).pathname;
  const reports: Array<ReturnType<typeof decodeSignedTelemetryEnvelope>> = [];
  const profilePath = new URL(TELEMETRY_PROFILE_UPLOAD_URL).pathname;

  const registered = new Map<string, InstallationIdentityPublic>();
  const crashes: Array<typeof SignedCrashReport.Type> = [];
  const profileReqs: Array<typeof ProfileUpload.Type> = [];
  const uploadedBlobs: Array<UploadedBlob> = [];
  const validPuts: Array<string> = [];
  const attempts: Array<string> = [];
  const profileDays = new Map<string, string>();

  const expectedPuts = new Map<
    string,
    { readonly byteLength: number; readonly sha256Hex: string }
  >();

  const handlePut = async (request: Request, key: string): Promise<Response> => {
    const expected = expectedPuts.get(key);

    if (expected === undefined) return new Response(null, { status: 403 });

    const bytes = new Uint8Array(await request.arrayBuffer());
    const digest = createHash("sha256").update(bytes).digest("hex");

    const validHeaders =
      request.headers.get("content-type") === PROFILE_CONTENT_TYPE &&
      request.headers.get("if-none-match") === "*" &&
      request.headers.get("x-amz-meta-sha256") === expected.sha256Hex;

    if (
      !validHeaders ||
      bytes.byteLength !== expected.byteLength ||
      digest !== expected.sha256Hex
    ) {
      return new Response(null, { status: 400 });
    }

    validPuts.push(new URL(request.url).pathname);
    const putStatus = options?.putStatus ?? 200;

    if (putStatus >= 200 && putStatus < 300) {
      uploadedBlobs.push({
        key,
        headers: Object.fromEntries(request.headers.entries()),
        bytes,
        sha256Hex: digest,
        gunzippedText: gunzipSync(bytes).toString("utf8"),
      });
    }

    return new Response(null, { status: putStatus });
  };

  const handleRegister = (rawBody: string): Response => {
    const id = decodeReg(rawBody);

    if (!verifyIdentity(id)) return new Response(null, { status: 422 });
    registered.set(id.installationId, id);

    return new Response(null, { status: 204 });
  };

  const handleCrash = (rawBody: string): Response => {
    const env = decodeCrash(rawBody);
    const pinned = registered.get(env.identity.installationId);

    if (pinned === undefined) return Response.json({ code: "not_registered" }, { status: 401 });

    if (!verifySignatures(crashSigningBytes(env.report), pinned, env.signatures)) {
      return Response.json({ code: "bad_signature" }, { status: 401 });
    }

    const override = crashResponses.shift();

    if (override !== undefined) return override;
    crashes.push(env);

    return new Response(null, { status: 204 });
  };

  const handleProfile = (rawBody: string, baseUrl: URL): Response => {
    const req = decodeProfileReq(rawBody);
    const pinned = registered.get(req.identity.installationId);

    if (pinned === undefined) return Response.json({ code: "not_registered" }, { status: 401 });

    const ttl = req.expiresAtUnixSeconds - Math.floor(getNow() / 1_000);

    if (ttl < 1 || ttl > PROFILE_MAX_TTL_SECONDS) {
      return Response.json({ code: "invalid_profile_expiry" }, { status: 422 });
    }

    if (!verifySignatures(profileSigningBytes(req), pinned, req.signatures)) {
      return Response.json({ code: "bad_signature" }, { status: 401 });
    }

    const day = new Date(getNow()).toISOString().slice(0, 10);
    const dayKey = `${req.identity.installationId}:${day}`;
    const existing = profileDays.get(dayKey);

    if (existing !== undefined && existing !== req.profileId) {
      return Response.json({ code: "profile_daily_limit" }, { status: 409 });
    }

    profileDays.set(dayKey, req.profileId);
    profileReqs.push(req);
    const objectKey = `${req.identity.installationId}/${req.profileId}`;

    expectedPuts.set(objectKey, { byteLength: req.byteLength, sha256Hex: req.sha256Hex });

    return Response.json(
      {
        url: new URL(`/r2/${objectKey}`, baseUrl).href,
        headers: {
          "content-length": String(req.byteLength),
          "content-type": PROFILE_CONTENT_TYPE,
          "if-none-match": "*",
          "x-amz-meta-sha256": req.sha256Hex,
        },
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  };

  const server: ReturnType<typeof Bun.serve> = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request): Promise<Response> {
      const url = new URL(request.url);

      if (request.method === "PUT" && url.pathname.startsWith("/r2/")) {
        return handlePut(request, url.pathname.slice("/r2/".length));
      }

      if (request.method !== "POST") return new Response(null, { status: 405 });
      const rawBody = await request.text();

      if (url.pathname === registerPath) return handleRegister(rawBody);

      if (url.pathname === crashPath) return handleCrash(rawBody);

      if (url.pathname === profilePath) return handleProfile(rawBody, server.url);

      if (url.pathname === reportPath) {
        const report = decodeSignedTelemetryEnvelope(JSON.parse(rawBody));
        const pinned = registered.get(report.identity.installationId);

        if (pinned === undefined || !verifyEnvelope(report))
          return new Response(null, { status: 401 });

        if (!checkPlausible(report.report, { now: getNow() }).ok)
          return new Response(null, { status: 422 });
        reports.push(report);

        return new Response(null, { status: 204 });
      }

      return new Response(null, { status: 404 });
    },
  });

  const request: TelemetryFetch = async (url, init) => {
    const target = new URL(url);
    attempts.push(`${init.method} ${target.pathname}`);

    if (target.origin !== server.url.origin) throw new Error(`Unexpected telemetry URL: ${url}`);

    return fetch(url, init);
  };

  return {
    registered,
    crashes,
    profileReqs,
    uploadedBlobs,
    reports,
    validPuts,
    attempts,
    request,
    reportUrl: new URL(reportPath, server.url).href,
    registrationUrl: new URL(registerPath, server.url).href,
    crashUrl: new URL(crashPath, server.url).href,
    profileUrl: new URL(profilePath, server.url).href,
    close: () => server.stop(true),
  };
};

test("Daemon crash reports hold until notice dismissal, send C2-signed scrubbed payloads, and purge on opt-out", async () => {
  const telemetryDir = join(tempDir(), "telemetry");
  const server = fakeServer();
  let now = START;

  const diag = createDaemonDiagnostics(
    {
      telemetryDir,
      version: VERSION,
      channel: STABLE_BUILD.channel,
      performanceClass: "low",
      now: () => now,
      request: server.request,
      registrationUrl: server.registrationUrl,
      crashUrl: server.crashUrl,
      profileUrl: server.profileUrl,
    },
    resolveConsent(DEFAULT_PRODUCT_TELEMETRY_SETTINGS, {}, STABLE_BUILD)
  );

  const emitter = new EventEmitter();
  const detach = installProcessCrashHooks(diag, emitter);

  try {
    const err = new Error("secret /Users/alice/private.txt token=xyz");
    err.stack = [
      "Error: secret /Users/alice/private.txt token=xyz",
      `    at boom (${new URL("../../engine/session.ts", import.meta.url).href}:123:4)`,
      "    at secretFn (/Users/alice/private-app/main.ts:1:1)",
    ].join("\n");

    emitter.emit("uncaughtExceptionMonitor", err, "uncaughtException");
    diag.recordNativeSignal();
    expect(diag.pendingCrashCount()).toBe(2);

    // Held: zero network calls.
    expect(await diag.flushCrashes()).toBe(0);
    expect(server.attempts).toEqual([]);

    // Release hold: registers and uploads both signed CrashReports.
    diag.updateConsent(resolveConsent(DISMISSED, {}, STABLE_BUILD));
    expect(await diag.flushCrashes()).toBe(2);
    expect(diag.pendingCrashCount()).toBe(0);
    expect(server.registered.size).toBe(1);
    expect(server.crashes).toHaveLength(2);

    const wire = JSON.stringify(server.crashes);

    expect(wire).not.toContain("alice");
    expect(wire).not.toContain("token=xyz");
    expect(wire).not.toContain("private.txt");
    expect(server.crashes[0]?.report).toMatchObject({
      tag: "crash-uncaught",
      processKind: "daemon",
      appVersion: VERSION,
      performanceClass: "low",
      frames: [
        { package: "external", file: "unknown", line: 0, column: 0, fn: "unknown" },
        { package: "external", file: "unknown", line: 0, column: 0, fn: "unknown" },
      ],
    });
    expect(server.crashes[1]?.report).toMatchObject({
      tag: "crash-native-signal",
      frames: [],
    });

    // Opt-out purges disk queue immediately.
    now += 60_000;
    diag.recordCrash("unhandledRejection", "at apps/daemon/src/main.ts:5:1");
    expect(diag.pendingCrashCount()).toBe(1);
    expect(existsSync(join(telemetryDir, "crashes.json"))).toBe(true);

    diag.updateConsent(resolveConsent(DISABLED_CRASHES, {}, STABLE_BUILD));
    expect(diag.pendingCrashCount()).toBe(0);
    expect(existsSync(join(telemetryDir, "crashes.json"))).toBe(false);
    expect(diag.recordCrash("uncaughtException", "at apps/daemon/src/main.ts:6:1")).toBe(false);
    expect(await diag.flushCrashes()).toBe(0);
    expect(server.attempts).toHaveLength(3);
  } finally {
    detach();
    diag.stop();
    await server.close();
  }
}, 60_000);

test("Daemon CPU Profiles: never captured when tier off or held, scrubbed and uploaded to presigned R2 once per UTC day", async () => {
  const telemetryDir = join(tempDir(), "telemetry");
  let now = START;
  const server = fakeServer({ getNow: () => now });
  let captures = 0;

  const captureProfile = async () => {
    captures += 1;

    return sampleRawProfile("alice-daemon");
  };

  // Stable default: cpuProfiles is OFF.
  const stableDiag = createDaemonDiagnostics(
    {
      telemetryDir,
      version: VERSION,
      channel: STABLE_BUILD.channel,
      now: () => now,
      registrationUrl: server.registrationUrl,
      crashUrl: server.crashUrl,
      profileUrl: server.profileUrl,
      captureProfile,
    },
    resolveConsent(DISMISSED, {}, STABLE_BUILD)
  );

  try {
    expect(
      await stableDiag.reportBudgetBreach({ metric: "turn-latency", observedMs: 12_000 })
    ).toEqual({ status: "skipped", reason: "tier-off" });
    expect(captures).toBe(0);
    expect(server.profileReqs).toHaveLength(0);

    // Nightly with notice still pending (held): still never captures.
    stableDiag.updateConsent(resolveConsent(DEFAULT_PRODUCT_TELEMETRY_SETTINGS, {}, NIGHTLY_BUILD));
    expect(
      await stableDiag.reportBudgetBreach({ metric: "turn-latency", observedMs: 12_000 })
    ).toEqual({ status: "skipped", reason: "not-sending" });
    expect(captures).toBe(0);

    // Nightly with notice dismissed: within budget does not capture.
    stableDiag.updateConsent(resolveConsent(DISMISSED, {}, NIGHTLY_BUILD));
    expect(
      await stableDiag.reportBudgetBreach({ metric: "turn-latency", observedMs: 2_000 })
    ).toEqual({ status: "skipped", reason: "within-budget" });
    expect(captures).toBe(0);

    // Over budget: captures, scrubs, gzips, signs, POSTs /profiles, PUTs R2.
    const uploaded = await stableDiag.reportBudgetBreach({
      metric: "turn-latency",
      observedMs: 8_500,
    });

    expect(uploaded.status).toBe("uploaded");

    if (uploaded.status !== "uploaded") throw new Error("expected uploaded");
    expect(captures).toBe(1);
    expect(server.profileReqs).toHaveLength(1);
    expect(server.uploadedBlobs).toHaveLength(1);

    const blob = server.uploadedBlobs[0]!;

    expect(blob.gunzippedText).not.toContain("alice-daemon");
    expect(blob.gunzippedText).not.toContain("private-project");
    expect(blob.gunzippedText).not.toContain("privatePlugin");
    expect(blob.gunzippedText).toContain("(external)");
    expect(blob.gunzippedText).not.toContain("accumulator.ts");
    expect(parseProfile(blob.gunzippedText, "/unused").durationMs).toBe(50);

    now += DAY_MS;
    expect(
      await stableDiag.reportBudgetBreach({ metric: "turn-latency", observedMs: 9_000 })
    ).toEqual({
      status: "skipped",
      reason: "pending-report",
    });
    now -= DAY_MS;

    // Pending ProfileId available once for the hourly Report.
    expect(stableDiag.takeUploadedProfileId(toUtcHour(now))).toBe(uploaded.profileId);
    expect(stableDiag.takeUploadedProfileId(toUtcHour(now))).toBeNull();

    // Second breach on same UTC day (even after restart) is blocked by daily cap.
    const restarted = createDaemonDiagnostics(
      {
        telemetryDir,
        version: "0.15.0-nightly.20261209",
        channel: NIGHTLY_BUILD.channel,
        now: () => now,
        registrationUrl: server.registrationUrl,
        crashUrl: server.crashUrl,
        profileUrl: server.profileUrl,
        captureProfile,
      },
      resolveConsent(DISMISSED, {}, NIGHTLY_BUILD)
    );

    expect(
      await restarted.reportBudgetBreach({ metric: "turn-latency", observedMs: 9_000 })
    ).toEqual({ status: "skipped", reason: "daily-cap" });
    expect(captures).toBe(1);

    // Next UTC day allows one new capture.
    now += DAY_MS;

    const nextDay = await restarted.reportBudgetBreach({
      metric: "turn-latency",
      observedMs: 9_000,
    });

    expect(nextDay.status).toBe("uploaded");
    expect(captures).toBe(2);
    expect(server.uploadedBlobs).toHaveLength(2);
  } finally {
    stableDiag.stop();
    await server.close();
  }
}, 60_000);

test("Daemon does not expose cpuProfileId when the R2 PUT fails", async () => {
  const telemetryDir = join(tempDir(), "telemetry");
  const server = fakeServer({ putStatus: 500 });

  const diag = createDaemonDiagnostics(
    {
      telemetryDir,
      version: "0.15.0-nightly.20261209",
      channel: NIGHTLY_BUILD.channel,
      now: () => START,
      request: server.request,
      registrationUrl: server.registrationUrl,
      crashUrl: server.crashUrl,
      profileUrl: server.profileUrl,
      captureProfile: async () => sampleRawProfile(),
    },
    resolveConsent(DISMISSED, {}, NIGHTLY_BUILD)
  );

  try {
    expect(await diag.reportBudgetBreach({ metric: "turn-latency", observedMs: 9_000 })).toEqual({
      status: "skipped",
      reason: "upload-failed",
    });
    expect(server.validPuts).toHaveLength(1);
    expect(diag.takeUploadedProfileId(toUtcHour(START))).toBeNull();
  } finally {
    diag.stop();
    await server.close();
  }
}, 60_000);

test("live node:inspector capture scrubs home and repo paths and parses with Traces parser", async () => {
  const controller = new AbortController();
  const raw = await captureInspectorCpuProfile(30, controller.signal);

  if (raw === null) throw new Error("expected live inspector capture");

  const scrubbed = scrubCpuProfile(raw);

  if (scrubbed === null) throw new Error("expected live profile to scrub cleanly");

  const json = JSON.stringify(scrubbed);

  expect(json).not.toContain(homedir());
  expect(json).not.toContain(process.cwd());
  expect(parseProfile(json, "/unused").durationMs).toBeGreaterThanOrEqual(0);
}, 60_000);

test("Daemon re-registers on 401 not_registered and aborts in-flight CPU Profile capture on tier opt-out", async () => {
  const telemetryDir = join(tempDir(), "telemetry");
  const server = fakeServer();
  let now = START;
  let captureAborted = false;
  let releaseCapture: (() => void) | undefined;
  let captureStarted: (() => void) | undefined;

  const started = new Promise<void>((resolve) => {
    captureStarted = resolve;
  });

  const diag = createDaemonDiagnostics(
    {
      telemetryDir,
      version: "0.15.0-nightly.20261209",
      channel: NIGHTLY_BUILD.channel,
      now: () => now,
      registrationUrl: server.registrationUrl,
      crashUrl: server.crashUrl,
      profileUrl: server.profileUrl,
      captureProfile: (_ms, signal) =>
        new Promise((resolve) => {
          captureStarted?.();
          signal.addEventListener(
            "abort",
            () => {
              captureAborted = true;
              resolve(null);
            },
            { once: true }
          );
          releaseCapture = () => resolve(sampleRawProfile());
        }),
    },
    resolveConsent(DISMISSED, {}, NIGHTLY_BUILD)
  );

  try {
    // First crash registers; then server forgets registration and returns 401 not_registered.
    diag.recordCrash("uncaughtException", "at apps/daemon/src/main.ts:1:1");
    expect(await diag.flushCrashes()).toBe(1);
    expect(server.crashes).toHaveLength(1);

    server.registered.clear();
    now += 60_000;
    diag.recordCrash("unhandledRejection", "at apps/daemon/src/main.ts:2:1");
    expect(await diag.flushCrashes()).toBe(0);
    expect(diag.pendingCrashCount()).toBe(1);

    // Next flush after backoff re-registers and delivers the queued crash.
    now += 2 * 60 * 60 * 1_000;
    expect(await diag.flushCrashes()).toBe(1);
    expect(server.crashes).toHaveLength(2);

    // Mid-capture consent withdrawal aborts profiling and never contacts /profiles or R2.
    const pending = diag.reportBudgetBreach({ metric: "turn-latency", observedMs: 9_000 });

    await started;
    diag.updateConsent(
      resolveConsent({ ...DISMISSED, explicit: true, cpuProfiles: false }, {}, NIGHTLY_BUILD)
    );
    releaseCapture?.();
    expect(await pending).toEqual({ status: "skipped", reason: "aborted" });
    expect(captureAborted).toBe(true);
    expect(server.profileReqs).toHaveLength(0);
    expect(server.uploadedBlobs).toHaveLength(0);
  } finally {
    diag.stop();
    await server.close();
  }
}, 60_000);

function raisePolarisCrash(): Error {
  return new Error(`secret user path ${homedir()}/private-repo/.env token=sk_secret`);
}

test("wired DaemonDiagnostics layer delivers a real Polaris crash to /crashes and sends nothing when disabled or POLARIS_TELEMETRY=no", async () => {
  const server = fakeServer();

  const runScenario = async (scenario: {
    readonly crashReports: boolean;
    readonly env: { readonly POLARIS_TELEMETRY?: string; readonly DO_NOT_TRACK?: string };
  }) => {
    const root = tempDir();
    const settingsPath = join(root, "host-settings.json");

    hostSettings(settingsPath).set(PRODUCT_TELEMETRY_SETTING_KEY, {
      ...DISMISSED,
      explicit: true,
      usageMetrics: true,
      crashReports: scenario.crashReports,
      cpuProfiles: false,
    });

    const emitter = new EventEmitter();

    const layer = daemonDiagnosticsLayer({
      telemetryDir: join(root, "telemetry"),
      settingsPath,
      env: scenario.env,
      build: STABLE_BUILD,
      version: VERSION,
      request: server.request,
      registrationUrl: server.registrationUrl,
      crashUrl: server.crashUrl,
      profileUrl: server.profileUrl,
      processTarget: emitter,
    });

    return Effect.runPromise(
      Effect.gen(function* () {
        yield* TestClock.setTime(START);

        return yield* Effect.gen(function* () {
          const diagnostics = yield* DaemonDiagnostics;

          emitter.emit("uncaughtExceptionMonitor", raisePolarisCrash(), "uncaughtException");

          return yield* Effect.promise(() => diagnostics.flushCrashes());
        }).pipe(Effect.provide(layer));
      }).pipe(Effect.provide(TestClock.layer()))
    );
  };

  try {
    expect(await runScenario({ crashReports: false, env: {} })).toBe(0);
    expect(server.attempts).toEqual([]);

    expect(await runScenario({ crashReports: true, env: { POLARIS_TELEMETRY: "no" } })).toBe(0);
    expect(server.attempts).toEqual([]);

    expect(await runScenario({ crashReports: true, env: {} })).toBe(1);
    expect(server.crashes).toHaveLength(1);
    const received = server.crashes[0]!;
    const wire = JSON.stringify(received);

    expect(wire).not.toContain(homedir());
    expect(wire).not.toContain("private-repo");
    expect(wire).not.toContain("sk_secret");
    expect(received.report.tag).toBe("crash-uncaught");
    expect(received.report.processKind).toBe("daemon");
    expect(received.report.frames.length).toBeGreaterThan(0);
    expect(received.report.frames.every((frame) => frame.package === "external")).toBe(true);
  } finally {
    await server.close();
  }
}, 60_000);

const measuredReply = (store: EventStore["Service"], key: string, latencyMs: number) => {
  const sessionId = SessionId.make(`diagnostic-${key}`);
  const turnId = TurnId.make(key);

  return store.commit({
    commandId: CommandId.make(key),
    decide: () =>
      Effect.succeed([
        DomainEvent.cases.SessionCreated.make({ session: makeSession(sessionId) }),
        DomainEvent.cases.TurnStarted.make({ turn: makeTurn(sessionId, turnId) }),
        DomainEvent.cases.TurnItemCompleted.make({
          sessionId,
          turnId,
          subagentId: null,
          item: TurnItem.cases.AssistantMessage.make({
            id: key,
            text: "reply never goes to Diagnostics",
            stats: new ReplyStats({ outputTokens: 5, latencyMs, durationMs: 100 }),
          }),
        }),
      ]),
  });
};

test("a live Turn latency breach uploads a scrubbed profile and the one hourly sender attaches it once without Usage Metrics", async () => {
  let now = START;
  const fake = fakeServer({ getNow: () => now });
  const root = tempDir();
  const profilePath = join(root, "profile-day");
  const settingsPath = join(root, "settings.json");

  hostSettings(settingsPath).set(PRODUCT_TELEMETRY_SETTING_KEY, {
    ...DISABLED_CRASHES,
    usageMetrics: false,
    cpuProfiles: true,
  });

  const subscribed = Promise.withResolvers<void>();
  const observed = Promise.withResolvers<{ observedMs: number; result: ProfileBreachResult }>();
  const firstTick = Promise.withResolvers<void>();
  const secondTick = Promise.withResolvers<void>();
  let ticks = 0;

  const layer = daemonTelemetryWithDiagnostics(
    {
      queuePath: join(root, "reports.json"),
      settingsPath,
      env: {},
      build: STABLE_BUILD,
      version: VERSION,
      jitterMs: 0,
      onTickComplete: () => {
        ticks++;

        if (ticks === 1) firstTick.resolve();

        if (ticks === 2) secondTick.resolve();
      },
      reportUrl: fake.reportUrl,
      registrationUrl: fake.registrationUrl,
    },
    {
      profileUrl: fake.profileUrl,
      captureProfile: async () => sampleRawProfile("profile-must-not-leak"),
      budgetObservation: {
        subscribed: subscribed.resolve,
        completed: (observedMs, result) => observed.resolve({ observedMs, result }),
      },
    }
  ).pipe(Layer.provideMerge(EventStore.layerSqlite(":memory:")));

  try {
    await Effect.runPromise(
      Effect.gen(function* () {
        yield* TestClock.setTime(now);
        yield* Effect.gen(function* () {
          const store = yield* EventStore;

          yield* Effect.promise(() => subscribed.promise);
          yield* measuredReply(store, "fast", 100);
          yield* measuredReply(store, "slow", 8_000);

          const observation = yield* Effect.promise(() => observed.promise);

          expect(fake.uploadedBlobs).toHaveLength(1);

          const profileId = fake.profileReqs[0]?.profileId;

          if (profileId === undefined) throw new Error("Missing profile upload request");
          expect(observation).toEqual({
            observedMs: 8000,
            result: { status: "uploaded", profileId },
          });
          expect(readFileSync(profilePath, "utf8")).toContain(profileId);
          expect(fake.uploadedBlobs[0]?.gunzippedText).not.toContain("profile-must-not-leak");
          expect(fake.uploadedBlobs[0]?.gunzippedText).toContain("(external)");
          expect(fake.reports).toHaveLength(0);

          now += 60 * 60_000;
          yield* TestClock.setTime(now);
          yield* Effect.promise(() => firstTick.promise);
          expect(fake.reports).toHaveLength(1);
          expect(readFileSync(profilePath, "utf8")).not.toContain(fake.profileReqs[0]!.profileId);
          expect(fake.reports[0]?.report).toMatchObject({
            kind: "hourly",
            usage: [],
            histograms: {},
            cpuProfileId: fake.profileReqs[0]?.profileId,
            installationId: fake.profileReqs[0]?.identity.installationId,
          });
          now += 60 * 60_000;
          yield* TestClock.setTime(now);
          yield* Effect.promise(() => secondTick.promise);

          const telemetry = yield* DaemonTelemetry;

          expect((yield* telemetry.status).queuedReports).toBe(0);
          expect(fake.reports).toHaveLength(1);
        }).pipe(Effect.provide(layer));
      }).pipe(Effect.provide(TestClock.layer()))
    );
  } finally {
    await fake.close();
  }
}, 60_000);
