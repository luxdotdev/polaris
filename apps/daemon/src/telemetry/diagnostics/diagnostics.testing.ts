import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { DEFAULT_PRODUCT_TELEMETRY_SETTINGS } from "@polaris/protocol";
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
} from "@polaris/telemetry";
import {
  InstallationIdentityPublic,
  verifyIdentity,
  verifySignatures,
} from "@polaris/telemetry/identity";
import { type TelemetryFetch } from "@polaris/telemetry/send";
import { Schema } from "effect";
import { daemonTelemetryBuild } from "../consent/index.ts";
import { type RawCpuProfile } from "./index.ts";

export const START = Date.parse("2026-12-09T14:15:00Z");

export const HOUR_MS = 60 * 60 * 1_000;

export const DAY_MS = 24 * HOUR_MS;

export const VERSION = "0.14.0";

export const STABLE_BUILD = daemonTelemetryBuild(VERSION, true);

export const NIGHTLY_BUILD = daemonTelemetryBuild("0.15.0-nightly.20261209", true);

export const DISMISSED = {
  ...DEFAULT_PRODUCT_TELEMETRY_SETTINGS,
  noticeDismissedAt: new Date(START).toISOString(),
};

export const DISABLED_CRASHES = {
  ...DISMISSED,
  explicit: true,
  usageMetrics: true,
  crashReports: false,
  cpuProfiles: false,
};

export const decodeReg = Schema.decodeUnknownSync(
  Schema.fromJsonString(InstallationIdentityPublic),
  {
    onExcessProperty: "error",
  }
);

export const decodeCrash = Schema.decodeUnknownSync(Schema.fromJsonString(SignedCrashReport), {
  onExcessProperty: "error",
});

export const decodeProfileReq = Schema.decodeUnknownSync(Schema.fromJsonString(ProfileUpload), {
  onExcessProperty: "error",
});

export const sampleRawProfile = (secretTag = "alice-secret"): RawCpuProfile => ({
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

export interface UploadedBlob {
  readonly key: string;
  readonly headers: Record<string, string>;
  readonly bytes: Uint8Array;
  readonly sha256Hex: string;
  readonly gunzippedText: string;
}

export const fakeServer = (options?: {
  readonly getNow?: () => number;
  readonly crashResponses?: Array<Response>;
  readonly putStatus?: number;
  readonly minRegistrationBits?: number;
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

    const minBits = options?.minRegistrationBits;

    // A raised target is only compared: solving one for real takes seconds to a minute.
    if (minBits === undefined ? !verifyIdentity(id) : id.pow.difficultyBits < minBits)
      return new Response(null, { status: 422 });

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
