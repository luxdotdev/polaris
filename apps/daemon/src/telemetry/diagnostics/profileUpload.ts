/**
 * Gzips, signs, and uploads a scrubbed CPU Profile via I1's `/profiles` presign route and R2 PUT
 * (ADR 0142, ENG-1386).
 */
import { createHash, randomBytes } from "node:crypto";
import { gzipSync } from "node:zlib";
import {
  PROFILE_CONTENT_TYPE,
  PROFILE_MAX_BYTES,
  PROFILE_MAX_TTL_SECONDS,
  ProfileId,
  ProfileUpload,
  TELEMETRY_PROFILE_UPLOAD_URL,
  TELEMETRY_REGISTER_URL,
  profileSigningBytes,
  type ResolvedConsent,
} from "@polaris/telemetry";
import {
  sign,
  toInstallationIdentityPublic,
  type InstallationKeyPair,
} from "@polaris/telemetry/identity";
import { Option, Schema } from "effect";
import { postRegistration, type TelemetryFetch } from "@polaris/telemetry/send";
import type { CrashIdentityProvider } from "./crashSender.ts";
import type { ScrubbedCpuProfile } from "./profileScrub.ts";

const ignoreCancelError = () => {};

const PresignResponse = Schema.Struct({
  url: Schema.String,
  headers: Schema.Record(Schema.String, Schema.String),
});

const ErrorBody = Schema.Struct({
  code: Schema.String,
});

const decodeChunk = Schema.decodeUnknownSync(Schema.Uint8Array);

const decodeUpload = Schema.decodeUnknownSync(ProfileUpload, { onExcessProperty: "error" });

const decodePresign = Schema.decodeUnknownOption(Schema.fromJsonString(PresignResponse));

const decodeErrorCode = Schema.decodeUnknownOption(Schema.fromJsonString(ErrorBody));

export interface ProfileUploadOptions {
  readonly identity: CrashIdentityProvider;
  readonly now: () => number;
  readonly request?: TelemetryFetch;
  readonly profileUrl?: string;
  readonly registrationUrl?: string;
  readonly ttlSeconds?: number;
}

export type ProfileUploadOutcome =
  | {
      readonly outcome: "uploaded";
      readonly profileId: ProfileId;
      readonly byteLength: number;
      readonly sha256Hex: string;
    }
  | { readonly outcome: "daily-limit" }
  | { readonly outcome: "aborted" }
  | { readonly outcome: "too-large"; readonly byteLength: number }
  | { readonly outcome: "skipped"; readonly reason: string }
  | { readonly outcome: "failed"; readonly reason: string };

const allowedPutUrl = (rawUrl: string, allowLoopbackHttp: boolean): boolean => {
  try {
    const parsed = new URL(rawUrl);

    if (parsed.protocol === "https:") return true;

    return (
      allowLoopbackHttp &&
      parsed.protocol === "http:" &&
      (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost")
    );
  } catch {
    return false;
  }
};

const readBoundedText = async (response: Response, maxBytes: number): Promise<string | null> => {
  const reader = response.body?.getReader();

  if (reader === undefined) return "";
  const decoder = new TextDecoder();
  let text = "";
  let total = 0;

  try {
    for (;;) {
      const part = await reader.read();

      if (part.done) return text + decoder.decode();
      const chunk = decodeChunk(part.value);
      total += chunk.byteLength;

      if (total > maxBytes) return null;
      text += decoder.decode(chunk, { stream: true });
    }
  } finally {
    await reader.cancel().catch(ignoreCancelError);
  }
};

const ensureRegistered = async (
  identity: CrashIdentityProvider,
  keys: InstallationKeyPair,
  request: TelemetryFetch,
  registrationUrl: string,
  now: () => number,
  signal: AbortSignal
): Promise<boolean> => {
  if (identity.registered(keys.installationId)) return true;

  const result = await postRegistration(request, registrationUrl, keys, signal, now);

  if (signal.aborted || result.outcome !== "accepted") return false;
  identity.markRegistered(keys.installationId);

  return true;
};

type PresignOutcome =
  | { readonly kind: "ok"; readonly presign: typeof PresignResponse.Type }
  | { readonly kind: "not-registered" | "daily-limit" | "failed"; readonly reason: string };

const requestPresign = async (
  request: TelemetryFetch,
  url: string,
  body: string,
  signal: AbortSignal
): Promise<PresignOutcome> => {
  const timeout = new AbortController();

  const timer = setTimeout(function abortRegistration() {
    timeout.abort();
  }, 10_000);

  try {
    signal.throwIfAborted();

    const response = await request(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
      credentials: "omit",
      redirect: "error",
      signal: AbortSignal.any([signal, timeout.signal]),
    });

    const text = await readBoundedText(response, 16_384);

    if (response.status === 200 && text !== null) {
      const parsed = decodePresign(text);

      if (Option.isSome(parsed)) return { kind: "ok", presign: parsed.value };

      return { kind: "failed", reason: "invalid-presign-response" };
    }

    const code = text === null ? null : (Option.getOrNull(decodeErrorCode(text))?.code ?? null);

    if (response.status === 401 && code === "not_registered") {
      return { kind: "not-registered", reason: "not-registered" };
    }

    if (response.status === 409 && code === "profile_daily_limit") {
      return { kind: "daily-limit", reason: "profile-daily-limit" };
    }

    return { kind: "failed", reason: `presign-http-${response.status}` };
  } catch {
    return { kind: "failed", reason: "presign-network" };
  } finally {
    clearTimeout(timer);
  }
};

const putCompressedProfile = async (
  request: TelemetryFetch,
  url: string,
  returnedHeaders: Readonly<Record<string, string>>,
  compressed: Uint8Array,
  signal: AbortSignal
): Promise<boolean> => {
  const timeout = new AbortController();

  const timer = setTimeout(function abortProfileUpload() {
    timeout.abort();
  }, 30_000);

  const headers = new Headers(returnedHeaders);

  if (!headers.has("content-type")) headers.set("content-type", PROFILE_CONTENT_TYPE);

  if (!headers.has("content-length")) headers.set("content-length", String(compressed.byteLength));

  try {
    signal.throwIfAborted();

    const response = await request(url, {
      method: "PUT",
      headers,
      body: compressed,
      credentials: "omit",
      redirect: "error",
      signal: AbortSignal.any([signal, timeout.signal]),
    });

    if (!response.bodyUsed) void response.body?.cancel().catch(ignoreCancelError);

    return response.status >= 200 && response.status < 300;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
};

const presignWithReauth = async (
  input: {
    readonly identity: CrashIdentityProvider;
    readonly keys: InstallationKeyPair;
    readonly request: TelemetryFetch;
    readonly profileUrl: string;
    readonly registrationUrl: string;
    readonly body: string;
    readonly now: () => number;
    readonly canSend: () => boolean;
  },
  signal: AbortSignal
): Promise<PresignOutcome> => {
  const first = await requestPresign(input.request, input.profileUrl, input.body, signal);

  if (first.kind !== "not-registered" || !input.canSend()) return first;
  input.identity.forgetRegistration();

  const registered = await ensureRegistered(
    input.identity,
    input.keys,
    input.request,
    input.registrationUrl,
    input.now,
    signal
  );

  if (!registered) return { kind: "failed", reason: "registration-failed" };

  return requestPresign(input.request, input.profileUrl, input.body, signal);
};

const computeExpiry = (nowMs: number, ttlSeconds?: number): number | null => {
  const nowSec = Math.floor(nowMs / 1_000);
  const endOfUtcDay = (Math.floor(nowMs / 86_400_000) + 1) * 86_400 - 1;
  const ttl = Math.min(PROFILE_MAX_TTL_SECONDS, Math.max(1, ttlSeconds ?? PROFILE_MAX_TTL_SECONDS));
  const expires = Math.min(nowSec + ttl, endOfUtcDay);

  return expires > nowSec ? expires : null;
};

const buildSignedUploadBody = async (
  keys: InstallationKeyPair,
  compressed: Uint8Array,
  expiresAtUnixSeconds: number
) => {
  const sha256Hex = createHash("sha256").update(compressed).digest("hex");
  const profileId = ProfileId.make(randomBytes(16).toString("hex"));

  const unsigned = {
    identity: toInstallationIdentityPublic(keys),
    profileId,
    byteLength: compressed.byteLength,
    sha256Hex,
    expiresAtUnixSeconds,
  };

  const signatures = await sign(profileSigningBytes(unsigned), keys);
  const body = JSON.stringify(decodeUpload({ ...unsigned, signatures }));

  return { profileId, sha256Hex, body };
};

const finishPut = async (
  presign: PresignOutcome,
  allowLoopbackHttp: boolean,
  request: TelemetryFetch,
  compressed: Uint8Array,
  profileId: ProfileId,
  sha256Hex: string,
  canSend: () => boolean,
  signal: AbortSignal
): Promise<ProfileUploadOutcome> => {
  if (presign.kind === "daily-limit") return { outcome: "daily-limit" };

  if (presign.kind !== "ok") return { outcome: "failed", reason: presign.reason };

  if (!allowedPutUrl(presign.presign.url, allowLoopbackHttp)) {
    return { outcome: "failed", reason: "unsafe-presign-url" };
  }

  const uploaded = await putCompressedProfile(
    request,
    presign.presign.url,
    presign.presign.headers,
    compressed,
    signal
  );

  if (!uploaded) {
    return canSend() ? { outcome: "failed", reason: "put-failed" } : { outcome: "aborted" };
  }

  return { outcome: "uploaded", profileId, byteLength: compressed.byteLength, sha256Hex };
};

/** Compresses, signs, requests a 120s presigned R2 URL, and PUTs a scrubbed CPU Profile. */
export const uploadScrubbedCpuProfile = async (
  profile: ScrubbedCpuProfile,
  options: ProfileUploadOptions,
  getConsent: () => ResolvedConsent,
  signal: AbortSignal
): Promise<ProfileUploadOutcome> => {
  const canSend = () => {
    const current = getConsent();

    return !signal.aborted && current.tiers.cpuProfiles && current.send;
  };

  if (!canSend()) return { outcome: "aborted" };

  const compressed = new Uint8Array(gzipSync(Buffer.from(JSON.stringify(profile), "utf8")));

  if (compressed.byteLength === 0) return { outcome: "skipped", reason: "empty" };

  if (compressed.byteLength > PROFILE_MAX_BYTES) {
    return { outcome: "too-large", byteLength: compressed.byteLength };
  }

  const expiresAtUnixSeconds = computeExpiry(options.now(), options.ttlSeconds);

  if (expiresAtUnixSeconds === null) return { outcome: "skipped", reason: "day-boundary" };

  const request = options.request ?? fetch;
  const profileUrl = options.profileUrl ?? TELEMETRY_PROFILE_UPLOAD_URL;
  const registrationUrl = options.registrationUrl ?? TELEMETRY_REGISTER_URL;
  const keys = await options.identity.getOrCreate();

  if (!canSend()) return { outcome: "aborted" };

  if (
    !(await ensureRegistered(options.identity, keys, request, registrationUrl, options.now, signal))
  ) {
    return canSend()
      ? { outcome: "failed", reason: "registration-failed" }
      : { outcome: "aborted" };
  }

  const { profileId, sha256Hex, body } = await buildSignedUploadBody(
    keys,
    compressed,
    expiresAtUnixSeconds
  );

  if (!canSend()) return { outcome: "aborted" };

  const presign = await presignWithReauth(
    {
      identity: options.identity,
      keys,
      request,
      profileUrl,
      registrationUrl,
      body,
      now: options.now,
      canSend,
    },
    signal
  );

  if (!canSend()) return { outcome: "aborted" };

  return finishPut(
    presign,
    options.profileUrl !== undefined,
    request,
    compressed,
    profileId,
    sha256Hex,
    canSend,
    signal
  );
};
