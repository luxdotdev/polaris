import { expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { DEFAULT_PRODUCT_TELEMETRY_SETTINGS } from "@polaris/protocol";
import {
  PROFILE_CONTENT_TYPE,
  ProfileUpload,
  SignedCrashReport,
  TELEMETRY_CRASH_UPLOAD_URL,
  TELEMETRY_PROFILE_UPLOAD_URL,
  TELEMETRY_REGISTER_URL,
  crashSigningBytes,
  profileSigningBytes,
  toUtcHour,
} from "@polaris/telemetry";
import {
  InstallationIdentityPublic,
  verifyIdentity,
  verifySignatures,
} from "@polaris/telemetry/identity";
import { Schema, Tracer } from "effect";
import { crashRecorder } from "../../crashes/index.ts";
import type { InternetFetch } from "../../net.ts";
import { createDesktopSenderIdentity } from "../identity.ts";
import { startDesktopDiagnostics, type ElectronDiagnosticsApp } from "./electron.ts";
import {
  createDesktopDiagnostics,
  desktopTelemetryBuild,
  installDesktopCrashHooks,
  resolveDesktopTelemetryConsent,
} from "./index.ts";

// Minting an Installation ID solves a random 17-bit proof of work, which can take seconds.
setDefaultTimeout(60_000);

const START = Date.parse("2026-12-09T15:10:00Z");

const DAY_MS = 24 * 60 * 60 * 1_000;

const STABLE_BUILD = desktopTelemetryBuild({
  version: "0.14.0",
  channel: "stable",
  isPackaged: true,
  dev: false,
});

const NIGHTLY_BUILD = desktopTelemetryBuild({
  version: "0.15.0-nightly.20261209",
  channel: "nightly",
  isPackaged: true,
  dev: false,
});

const DISMISSED = {
  ...DEFAULT_PRODUCT_TELEMETRY_SETTINGS,
  noticeDismissedAt: new Date(START).toISOString(),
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

const memoryIdentity = (userData: string, now: () => number) => {
  let body: string | undefined;

  return createDesktopSenderIdentity(
    join(userData, "telemetry"),
    {
      read: async () => body,
      write: async (next) => {
        body = next;
      },
    },
    now
  );
};

const testFetch: InternetFetch = (url, init) => globalThis.fetch(url, init);

const fakeIngest = ({
  minBits,
  now = () => 0,
}: { readonly minBits?: number; readonly now?: () => number } = {}) => {
  const registerPath = new URL(TELEMETRY_REGISTER_URL).pathname;
  const crashPath = new URL(TELEMETRY_CRASH_UPLOAD_URL).pathname;
  const profilePath = new URL(TELEMETRY_PROFILE_UPLOAD_URL).pathname;
  const keys = new Map<string, InstallationIdentityPublic>();
  const crashes: Array<typeof SignedCrashReport.Type> = [];
  const uploads: Array<{ readonly key: string; readonly gunzipped: string }> = [];
  const expected = new Map<string, { readonly byteLength: number; readonly sha256Hex: string }>();

  const handlePut = async (request: Request, key: string): Promise<Response> => {
    const want = expected.get(key);

    if (want === undefined) return new Response(null, { status: 403 });
    const bytes = new Uint8Array(await request.arrayBuffer());
    const digest = createHash("sha256").update(bytes).digest("hex");

    if (
      request.headers.get("content-type") !== PROFILE_CONTENT_TYPE ||
      request.headers.get("x-amz-meta-sha256") !== want.sha256Hex ||
      bytes.byteLength !== want.byteLength ||
      digest !== want.sha256Hex
    ) {
      return new Response(null, { status: 400 });
    }

    uploads.push({ key, gunzipped: gunzipSync(bytes).toString("utf8") });

    return new Response(null, { status: 200 });
  };

  const handleRegister = (rawBody: string): Response => {
    const reg = decodeReg(rawBody);

    // A raised target is only compared: solving one for real takes seconds to a minute.
    if (minBits !== undefined && reg.pow.difficultyBits < minBits)
      return new Response(null, {
        status: 428,
        headers: { "Telemetry-PoW-Bits": String(minBits) },
      });

    if (minBits === undefined && !verifyIdentity(reg)) return new Response(null, { status: 422 });
    keys.set(reg.installationId, reg);

    return new Response(null, { status: 204 });
  };

  const handleCrash = (rawBody: string): Response => {
    const env = decodeCrash(rawBody);
    const pinned = keys.get(env.identity.installationId);

    if (pinned === undefined) return Response.json({ code: "not_registered" }, { status: 401 });

    if (!verifySignatures(crashSigningBytes(env.report), pinned, env.signatures)) {
      return Response.json({ code: "bad_signature" }, { status: 401 });
    }

    crashes.push(env);

    return new Response(null, { status: 204 });
  };

  const handleProfile = (rawBody: string, baseUrl: URL): Response => {
    const req = decodeProfileReq(rawBody);
    const pinned = keys.get(req.identity.installationId);

    if (pinned === undefined) return Response.json({ code: "not_registered" }, { status: 401 });

    if (!verifySignatures(profileSigningBytes(req), pinned, req.signatures)) {
      return Response.json({ code: "bad_signature" }, { status: 401 });
    }

    if (req.expiresAtUnixSeconds * 1_000 <= now())
      return Response.json({ code: "expired" }, { status: 400 });

    const key = `${req.identity.installationId}/${req.profileId}`;

    expected.set(key, { byteLength: req.byteLength, sha256Hex: req.sha256Hex });

    return Response.json({
      url: new URL(`/r2/${key}`, baseUrl).href,
      headers: {
        "content-length": String(req.byteLength),
        "content-type": PROFILE_CONTENT_TYPE,
        "if-none-match": "*",
        "x-amz-meta-sha256": req.sha256Hex,
      },
    });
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

      return new Response(null, { status: 404 });
    },
  });

  return {
    crashes,
    uploads,
    registrationUrl: new URL(registerPath, server.url).href,
    crashUrl: new URL(crashPath, server.url).href,
    profileUrl: new URL(profilePath, server.url).href,
    close: () => server.stop(true),
  };
};

test("Desktop main diagnostics wires into crashRecorder, signs client CrashReports, and caps CPU Profiles to 1/UTC day", async () => {
  const userDataDir = mkdtempSync(join(tmpdir(), "polaris-desktop-diag-"));
  const server = fakeIngest();
  let now = START;
  let captures = 0;

  const diag = createDesktopDiagnostics(
    {
      userDataDir,
      identity: memoryIdentity(userDataDir, () => now),
      appVersion: "0.14.0",
      channel: STABLE_BUILD.channel,
      performanceClass: "high",
      now: () => now,
      request: testFetch,
      registrationUrl: server.registrationUrl,
      crashUrl: server.crashUrl,
      profileUrl: server.profileUrl,
      captureProfile: async () => {
        captures += 1;

        return {
          startTime: 1_000,
          endTime: 21_000,
          samples: [2],
          timeDeltas: [20_000],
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
              children: [2],
            },
            {
              id: 2,
              callFrame: {
                functionName: "switchWorkspace",
                scriptId: "1",
                url: new URL("./scrub.ts", import.meta.url).href,
                lineNumber: 88,
                columnNumber: 3,
              },
            },
          ],
        };
      },
    },
    resolveDesktopTelemetryConsent(DISMISSED, {}, STABLE_BUILD)
  );

  const record = crashRecorder(diag.crashSink);
  const target = new EventEmitter();
  const detach = installDesktopCrashHooks(diag, target);

  try {
    // Renderer crash through crashRecorder + main unhandled rejection.
    record({
      process: "renderer",
      kind: "error",
      message: "secret /Users/carol.secret/repo/file.ts",
      stack: [
        "Error: secret /Users/carol.secret/repo/file.ts",
        "    at onClick (app://polaris/assets/app-123.js:11:2)",
      ].join("\n"),
    });
    const mainErr = new Error("main secret token=abc");
    mainErr.stack = [
      "Error: main secret token=abc",
      `    at openWindow (${new URL("./scrub.ts", import.meta.url).href}:40:2)`,
    ].join("\n");
    target.emit("uncaughtExceptionMonitor", mainErr, "unhandledRejection");

    expect(await diag.flushCrashes()).toBe(2);
    expect(server.crashes).toHaveLength(2);
    expect(JSON.stringify(server.crashes)).not.toContain("carol.secret");
    expect(JSON.stringify(server.crashes)).not.toContain("token=abc");
    expect(server.crashes.every((c) => c.report.processKind === "client")).toBe(true);

    // Stable default: cpuProfiles is off, so Workspace switch over 100 ms does not capture.
    expect(await diag.reportBudgetBreach({ metric: "workspace-switch", observedMs: 220 })).toEqual({
      status: "skipped",
      reason: "tier-off",
    });
    expect(captures).toBe(0);

    // Nightly: Workspace switch over 100 ms captures, scrubs, gzips and PUTs to R2.
    diag.updateConsent(resolveDesktopTelemetryConsent(DISMISSED, {}, NIGHTLY_BUILD));
    const uploaded = await diag.reportBudgetBreach({ metric: "workspace-switch", observedMs: 220 });

    expect(uploaded.status).toBe("uploaded");

    if (uploaded.status !== "uploaded") throw new Error("expected uploaded");
    expect(captures).toBe(1);
    expect(server.uploads).toHaveLength(1);
    expect(server.uploads[0]?.gunzipped).not.toContain("carol.secret");
    expect(server.uploads[0]?.gunzipped).toContain("(external)");
    expect(server.uploads[0]?.gunzipped).not.toContain("scrub.ts");
    now += DAY_MS;
    expect(await diag.reportBudgetBreach({ metric: "frame-budget", observedMs: 40 })).toEqual({
      status: "skipped",
      reason: "pending-report",
    });
    expect(diag.peekProfileForReport(toUtcHour(now))).toBe(uploaded.profileId);
    now -= DAY_MS;
    diag.profileQueued(uploaded.profileId);
    expect(diag.peekProfileForReport()).toBeNull();

    // Second breach (frame budget) on same UTC day is blocked by daily cap.
    expect(await diag.reportBudgetBreach({ metric: "frame-budget", observedMs: 40 })).toEqual({
      status: "skipped",
      reason: "daily-cap",
    });
    expect(captures).toBe(1);

    // Next UTC day allows capture on frame-budget breach.
    now += DAY_MS;

    const nextDay = await diag.reportBudgetBreach({ metric: "frame-budget", observedMs: 40 });

    expect(nextDay.status).toBe("uploaded");
    expect(captures).toBe(2);

    // Turning off telemetry purges pending crashes and clears pending cpuProfileId.
    record({
      process: "renderer",
      kind: "boundary",
      message: "queued before opt-out",
      stack: "at onRender (app://polaris/assets/app.js:1:1)",
    });
    expect(diag.pendingCrashCount()).toBe(1);
    diag.updateConsent(
      resolveDesktopTelemetryConsent(
        {
          ...DISMISSED,
          explicit: true,
          usageMetrics: false,
          crashReports: false,
          cpuProfiles: false,
        },
        {},
        NIGHTLY_BUILD
      )
    );
    expect(diag.pendingCrashCount()).toBe(0);
    expect(diag.peekProfileForReport()).toBeNull();
  } finally {
    detach();
    diag.dispose();
    await server.close();
    rmSync(userDataDir, { recursive: true, force: true });
  }
});

test.each(["crash", "profile"] as const)(
  "a Diagnostics-only install registers with the shared raised proof to send a %s",
  async (kind) => {
    const userDataDir = mkdtempSync(join(tmpdir(), "polaris-desktop-diag-"));
    let now = START;
    const server = fakeIngest({ minBits: 18, now: () => now });
    const identity = memoryIdentity(userDataDir, () => START);
    const { installationId } = await identity.getOrCreate();
    identity.registration?.saveRegistration(
      { installationId, pow: { nonce: 1, difficultyBits: 18 } },
      START
    );

    const diag = createDesktopDiagnostics(
      {
        userDataDir,
        identity,
        appVersion: "0.14.0",
        channel: STABLE_BUILD.channel,
        now: () => now,
        request: async (url, init) => {
          const response = await testFetch(url, init);

          // Solving the raised proof outlasts an upload request's two minutes.
          if (url === server.registrationUrl) now += 3 * 60_000;

          return response;
        },
        registrationUrl: server.registrationUrl,
        crashUrl: server.crashUrl,
        profileUrl: server.profileUrl,
        captureProfile: async () => ({
          startTime: 0,
          endTime: 1,
          samples: [1],
          timeDeltas: [1],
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
            },
          ],
        }),
      },
      resolveDesktopTelemetryConsent(
        { ...DISMISSED, explicit: true, usageMetrics: false, cpuProfiles: true },
        {},
        STABLE_BUILD
      )
    );

    try {
      if (kind === "crash") {
        diag.recordMainError("uncaughtException", new Error("boom"));
        expect(await diag.flushCrashes()).toBe(1);
        expect(server.crashes).toHaveLength(1);
      } else {
        const breach = { metric: "workspace-switch", observedMs: 220 } as const;
        expect((await diag.reportBudgetBreach(breach)).status).toBe("uploaded");
        expect(server.uploads).toHaveLength(1);
      }
    } finally {
      diag.dispose();
      await server.close();
      rmSync(userDataDir, { recursive: true, force: true });
    }
  }
);

function raiseDesktopPolarisCrash(): Error {
  return new Error(`secret desktop path ${homedir()}/private-repo/.env token=sk_desktop`);
}

test("wired startDesktopDiagnostics delivers a real Polaris crash to /crashes and sends nothing when disabled or POLARIS_TELEMETRY=no", async () => {
  const server = fakeIngest();

  const runWired = async (scenario: {
    readonly crashReports: boolean;
    readonly env: { readonly POLARIS_TELEMETRY?: string; readonly DO_NOT_TRACK?: string };
  }) => {
    const userData = mkdtempSync(join(tmpdir(), "polaris-desktop-wired-"));
    const logsDir = join(userData, "logs");
    const appEvents = new EventEmitter();
    const processTarget = new EventEmitter();

    const fakeApp: ElectronDiagnosticsApp = {
      isPackaged: true,
      getVersion: () => "0.14.0",
      getPath: () => logsDir,
      once: (event, listener) => {
        appEvents.once(event, listener);

        return fakeApp;
      },
    };

    const wired = startDesktopDiagnostics({
      app: fakeApp,
      userData,
      identity: memoryIdentity(userData, () => START),
      dev: false,
      settings: {
        appUpdateChannel: "stable",
        productTelemetry: {
          ...DISMISSED,
          explicit: true,
          usageMetrics: true,
          crashReports: scenario.crashReports,
          cpuProfiles: false,
        },
      },
      env: scenario.env,
      tracer: Tracer.nativeTracer,
      request: testFetch,
      now: () => START,
      registrationUrl: server.registrationUrl,
      crashUrl: server.crashUrl,
      profileUrl: server.profileUrl,
      processTarget,
    });

    try {
      await wired.diagnostics.flushCrashes();
      processTarget.emit(
        "uncaughtExceptionMonitor",
        raiseDesktopPolarisCrash(),
        "uncaughtException"
      );
      await wired.diagnostics.flushCrashes();
    } finally {
      appEvents.emit("will-quit");
      rmSync(userData, { recursive: true, force: true });
    }
  };

  try {
    // 1. crashReports off: nothing sent.
    await runWired({ crashReports: false, env: {} });
    expect(server.crashes).toHaveLength(0);

    // 2. POLARIS_TELEMETRY=no (C4 override): nothing sent.
    await runWired({ crashReports: true, env: { POLARIS_TELEMETRY: "no" } });
    expect(server.crashes).toHaveLength(0);

    // 3. Enabled & dismissed: real Polaris crash reaches /crashes verified and scrubbed.
    await runWired({ crashReports: true, env: {} });
    expect(server.crashes).toHaveLength(1);
    const received = server.crashes[0]!;
    const wire = JSON.stringify(received);

    expect(wire).not.toContain(homedir());
    expect(wire).not.toContain("private-repo");
    expect(wire).not.toContain("sk_desktop");
    expect(received.report.tag).toBe("crash-uncaught");
    expect(received.report.processKind).toBe("client");
    expect(received.report.frames.length).toBeGreaterThan(0);
    expect(received.report.frames.every((frame) => frame.package === "external")).toBe(true);
  } finally {
    await server.close();
  }
});
