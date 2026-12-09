/**
 * Opt-in Desktop main-process CPU Profile capture, budget gate, daily UTC cap, and R2 upload
 * (ADR 0142, ENG-1386).
 */
import { createHash, randomBytes } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import {
  PROFILE_CONTENT_TYPE,
  PROFILE_MAX_BYTES,
  PROFILE_MAX_TTL_SECONDS,
  ProfileId,
  ProfileUpload,
  TELEMETRY_PROFILE_UPLOAD_URL,
  TELEMETRY_REGISTER_URL,
  UtcHour,
  profileSigningBytes,
  toUtcHour,
  type ResolvedConsent,
} from "@polaris/telemetry";
import {
  sign,
  toInstallationIdentityPublic,
  type InstallationKeyPair,
} from "@polaris/telemetry/identity";
import { Option, Schema } from "effect";
import type { InternetFetch } from "../../net.ts";
import {
  desktopIdentityFiles,
  postTelemetryJson,
  readBoundedResponseText,
  readPrivateFile,
  replacePrivateFile,
  type DesktopIdentityProvider,
} from "./files.ts";
import { RawDesktopCpuProfile, scrubDesktopCpuProfile } from "./scrub.ts";

export type DesktopBudgetMetric = "turn-latency" | "workspace-switch" | "frame-budget";

export interface DesktopProfileBudgets {
  readonly turnLatencyMs: number;
  readonly workspaceSwitchMs: number;
  readonly frameBudgetMs: number;
}

export const DEFAULT_DESKTOP_PROFILE_BUDGETS: DesktopProfileBudgets = {
  turnLatencyMs: 5_000,
  workspaceSwitchMs: 100,
  frameBudgetMs: 16.7,
};

export interface DesktopBudgetSample {
  readonly metric: DesktopBudgetMetric;
  readonly observedMs: number;
}

export const isDesktopBudgetExceeded = (
  sample: DesktopBudgetSample,
  budgets: DesktopProfileBudgets = DEFAULT_DESKTOP_PROFILE_BUDGETS
): boolean => {
  if (!Number.isFinite(sample.observedMs) || sample.observedMs <= 0) return false;

  switch (sample.metric) {
    case "turn-latency":
      return sample.observedMs > budgets.turnLatencyMs;
    case "workspace-switch":
      return sample.observedMs > budgets.workspaceSwitchMs;
    case "frame-budget":
      return sample.observedMs > budgets.frameBudgetMs;
  }
};

export type DesktopProfileCaptureFn = (
  durationMs: number,
  signal: AbortSignal
) => Promise<RawDesktopCpuProfile | null>;

const decodeRawProfile = Schema.decodeUnknownOption(RawDesktopCpuProfile);

const sleepAbortable = (ms: number, signal: AbortSignal): Promise<boolean> =>
  new Promise((resolve) => {
    if (signal.aborted) {
      resolve(false);

      return;
    }

    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };

    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve(true);
    }, ms);

    signal.addEventListener("abort", onAbort, { once: true });
  });

const postInspector = <T>(
  session: { post: (method: string, callback: (err: Error | null, result?: T) => void) => void },
  method: string
): Promise<T | undefined> =>
  new Promise((resolve, reject) => {
    session.post(method, (err, result) => {
      if (err !== null) reject(err);
      else resolve(result);
    });
  });

export const captureDesktopInspectorProfile: DesktopProfileCaptureFn = async (
  durationMs,
  signal
) => {
  if (signal.aborted) return null;
  const { Session } = await import("node:inspector");

  if (signal.aborted) return null;
  const session = new Session();
  let connected = false;
  let started = false;

  try {
    session.connect();
    connected = true;
    await postInspector(session, "Profiler.enable");

    if (signal.aborted) return null;
    await postInspector(session, "Profiler.start");
    started = true;

    const completed = await sleepAbortable(Math.max(10, durationMs), signal);

    if (!completed || signal.aborted) return null;

    const result = await postInspector<{ readonly profile?: Schema.Json }>(
      session,
      "Profiler.stop"
    );

    started = false;

    return result?.profile === undefined
      ? null
      : Option.getOrNull(decodeRawProfile(result.profile));
  } catch {
    return null;
  } finally {
    if (started) await postInspector(session, "Profiler.stop").catch(() => {});

    if (connected) {
      try {
        session.disconnect();
      } catch {
        // Ignore teardown errors.
      }
    }
  }
};

const UtcDay = Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/));

const DayState = Schema.Struct({
  lastDay: Schema.NullOr(UtcDay),
  pending: Schema.NullOr(Schema.Struct({ id: ProfileId, hour: UtcHour })),
});

type DayState = typeof DayState.Type;

const EMPTY_DAY: DayState = { lastDay: null, pending: null };

const decodeDay = Schema.decodeUnknownSync(Schema.fromJsonString(DayState), {
  onExcessProperty: "error",
});

const decodeUpload = Schema.decodeUnknownSync(ProfileUpload, { onExcessProperty: "error" });

const PresignPayload = Schema.Struct({
  url: Schema.String,
  headers: Schema.Record(Schema.String, Schema.String),
});

const decodePresign = Schema.decodeUnknownOption(Schema.fromJsonString(PresignPayload));

const decodeErrorCode = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ code: Schema.String }))
);

const utcDayOf = (nowMs: number): string => new Date(nowMs).toISOString().slice(0, 10);

const computeExpiry = (nowMs: number, ttlSeconds?: number): number | null => {
  const nowSec = Math.floor(nowMs / 1_000);
  const endOfUtcDay = (Math.floor(nowMs / 86_400_000) + 1) * 86_400 - 1;
  const ttl = Math.min(PROFILE_MAX_TTL_SECONDS, Math.max(1, ttlSeconds ?? PROFILE_MAX_TTL_SECONDS));
  const expires = Math.min(nowSec + ttl, endOfUtcDay);

  return expires > nowSec ? expires : null;
};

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

export type DesktopProfileResult =
  | { readonly status: "uploaded"; readonly profileId: ProfileId }
  | {
      readonly status: "skipped";
      readonly reason:
        | "tier-off"
        | "not-sending"
        | "within-budget"
        | "daily-cap"
        | "in-flight"
        | "capture-empty"
        | "scrub-failed"
        | "too-large"
        | "aborted"
        | "upload-failed";
    };

export interface DesktopProfileDiagnosticsOptions {
  readonly telemetryDir: string;
  readonly now: () => number;
  readonly request: InternetFetch;
  readonly profileUrl?: string;
  readonly registrationUrl?: string;
  readonly identity?: DesktopIdentityProvider;
  readonly budgets?: DesktopProfileBudgets;
  readonly captureProfile?: DesktopProfileCaptureFn;
  readonly captureDurationMs?: number;
  readonly ttlSeconds?: number;
}

export interface DesktopProfileDiagnostics {
  readonly reportBudgetBreach: (sample: DesktopBudgetSample) => Promise<DesktopProfileResult>;
  readonly takeUploadedProfileId: (hour?: UtcHour) => ProfileId | null;
  readonly updateConsent: (next: ResolvedConsent) => void;
  readonly reset: () => void;
  readonly stop: () => void;
}

type PresignResult =
  | { readonly kind: "ok"; readonly presign: typeof PresignPayload.Type }
  | { readonly kind: "not-registered" | "daily-limit" | "failed" };

const requestProfilePresign = async (
  request: InternetFetch,
  url: string,
  body: string,
  signal: AbortSignal
): Promise<PresignResult> => {
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), 10_000);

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

    const text = await readBoundedResponseText(response, 16_384);

    if (response.status === 200 && text !== null) {
      const parsed = decodePresign(text);

      if (Option.isSome(parsed)) return { kind: "ok", presign: parsed.value };
    }

    const code = text === null ? null : (Option.getOrNull(decodeErrorCode(text))?.code ?? null);

    if (response.status === 401 && code === "not_registered") return { kind: "not-registered" };

    if (response.status === 409 && code === "profile_daily_limit") return { kind: "daily-limit" };

    return { kind: "failed" };
  } catch {
    return { kind: "failed" };
  } finally {
    clearTimeout(timer);
  }
};

const putProfileBytes = async (
  request: InternetFetch,
  url: string,
  returnedHeaders: Readonly<Record<string, string>>,
  compressed: Uint8Array,
  signal: AbortSignal
): Promise<boolean> => {
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), 30_000);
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

    if (!response.bodyUsed) void response.body?.cancel().catch(() => {});

    return response.status >= 200 && response.status < 300;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
};

export const createDesktopProfileDiagnostics = (
  options: DesktopProfileDiagnosticsOptions,
  initial: ResolvedConsent
): DesktopProfileDiagnostics => {
  const { telemetryDir, now, request } = options;
  const dayPath = join(telemetryDir, "profile-day");
  const identity = options.identity ?? desktopIdentityFiles(telemetryDir, now);
  const budgets = options.budgets ?? DEFAULT_DESKTOP_PROFILE_BUDGETS;
  const capture = options.captureProfile ?? captureDesktopInspectorProfile;
  const captureDurationMs = options.captureDurationMs ?? 5_000;
  const profileUrl = options.profileUrl ?? TELEMETRY_PROFILE_UPLOAD_URL;
  const registrationUrl = options.registrationUrl ?? TELEMETRY_REGISTER_URL;
  const allowLoopbackHttp = options.profileUrl !== undefined;

  let savedDay: DayState | undefined;
  let consent = initial;
  let controller: AbortController | undefined;

  const loadDay = (): DayState => {
    if (savedDay !== undefined) return savedDay;
    const raw = readPrivateFile(dayPath, 4_096);

    if (raw === undefined) {
      savedDay = EMPTY_DAY;

      return savedDay;
    }

    try {
      savedDay = decodeDay(raw);
    } catch {
      savedDay = EMPTY_DAY;
    }

    return savedDay;
  };

  const saveDay = (state: DayState) => {
    replacePrivateFile(dayPath, JSON.stringify(state));
    savedDay = state;
  };

  const canSend = (signal: AbortSignal) =>
    !signal.aborted && consent.tiers.cpuProfiles && consent.send;

  const ensureRegistered = async (
    keys: InstallationKeyPair,
    signal: AbortSignal
  ): Promise<boolean> => {
    if (identity.registered(keys.installationId)) return true;

    const result = await postTelemetryJson(
      request,
      registrationUrl,
      JSON.stringify(toInstallationIdentityPublic(keys)),
      signal,
      now()
    );

    if (signal.aborted || result.outcome !== "accepted") return false;
    identity.markRegistered(keys.installationId);

    return true;
  };

  const presignWithReauth = async (
    keys: InstallationKeyPair,
    body: string,
    signal: AbortSignal
  ): Promise<PresignResult> => {
    const first = await requestProfilePresign(request, profileUrl, body, signal);

    if (first.kind !== "not-registered" || !canSend(signal)) return first;
    identity.forgetRegistration();

    if (!(await ensureRegistered(keys, signal))) return { kind: "failed" };

    return requestProfilePresign(request, profileUrl, body, signal);
  };

  const upload = async (
    compressed: Uint8Array,
    signal: AbortSignal
  ): Promise<DesktopProfileResult> => {
    const expiresAtUnixSeconds = computeExpiry(now(), options.ttlSeconds);

    if (expiresAtUnixSeconds === null) return { status: "skipped", reason: "upload-failed" };

    const keys = await identity.getOrCreate();

    if (!canSend(signal)) return { status: "skipped", reason: "aborted" };

    if (!(await ensureRegistered(keys, signal))) {
      return { status: "skipped", reason: canSend(signal) ? "upload-failed" : "aborted" };
    }

    const profileId = ProfileId.make(randomBytes(16).toString("hex"));
    const sha256Hex = createHash("sha256").update(compressed).digest("hex");

    const unsigned = {
      identity: toInstallationIdentityPublic(keys),
      profileId,
      byteLength: compressed.byteLength,
      sha256Hex,
      expiresAtUnixSeconds,
    };

    const signatures = await sign(profileSigningBytes(unsigned), keys);

    if (!canSend(signal)) return { status: "skipped", reason: "aborted" };

    const body = JSON.stringify(decodeUpload({ ...unsigned, signatures }));
    const presign = await presignWithReauth(keys, body, signal);

    if (!canSend(signal)) return { status: "skipped", reason: "aborted" };

    if (presign.kind === "daily-limit") return { status: "skipped", reason: "daily-cap" };

    if (presign.kind !== "ok" || !allowedPutUrl(presign.presign.url, allowLoopbackHttp)) {
      return { status: "skipped", reason: "upload-failed" };
    }

    const ok = await putProfileBytes(
      request,
      presign.presign.url,
      presign.presign.headers,
      compressed,
      signal
    );

    if (!ok) return { status: "skipped", reason: canSend(signal) ? "upload-failed" : "aborted" };

    saveDay({ lastDay: utcDayOf(now()), pending: { id: profileId, hour: toUtcHour(now()) } });

    return { status: "uploaded", profileId };
  };

  return {
    reportBudgetBreach: async (sample) => {
      if (!consent.tiers.cpuProfiles) return { status: "skipped", reason: "tier-off" };

      if (!consent.send) return { status: "skipped", reason: "not-sending" };

      if (!isDesktopBudgetExceeded(sample, budgets)) {
        return { status: "skipped", reason: "within-budget" };
      }

      if (controller !== undefined) return { status: "skipped", reason: "in-flight" };

      const at = now();
      const today = utcDayOf(at);

      if (loadDay().lastDay === today) return { status: "skipped", reason: "daily-cap" };

      saveDay({ ...loadDay(), lastDay: today });
      controller = new AbortController();
      const { signal } = controller;

      try {
        const raw = await capture(captureDurationMs, signal);

        if (!canSend(signal)) return { status: "skipped", reason: "aborted" };

        if (raw === null) return { status: "skipped", reason: "capture-empty" };
        const scrubbed = scrubDesktopCpuProfile(raw);

        if (scrubbed === null) return { status: "skipped", reason: "scrub-failed" };

        const compressed = new Uint8Array(gzipSync(Buffer.from(JSON.stringify(scrubbed), "utf8")));

        if (compressed.byteLength === 0 || compressed.byteLength > PROFILE_MAX_BYTES) {
          return { status: "skipped", reason: "too-large" };
        }

        return await upload(compressed, signal);
      } finally {
        controller = undefined;
      }
    },
    takeUploadedProfileId: (hour) => {
      if (!consent.tiers.cpuProfiles) return null;
      const current = loadDay();

      if (current.pending === null) return null;

      if (hour !== undefined && current.pending.hour !== hour) return null;
      const id = current.pending.id;

      saveDay({ ...current, pending: null });

      return id;
    },
    updateConsent: (next) => {
      if (!next.tiers.cpuProfiles || !next.send) {
        controller?.abort();

        if (!next.tiers.cpuProfiles && loadDay().pending !== null) {
          saveDay({ ...loadDay(), pending: null });
        }
      }

      consent = next;
    },
    reset: () => {
      controller?.abort();
      savedDay = undefined;
      rmSync(dayPath, { force: true });
      savedDay = EMPTY_DAY;
    },
    stop: () => controller?.abort(),
  };
};
