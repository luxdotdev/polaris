/**
 * Desktop main-process crash report queue, `CrashSink`, and signed uploader (ADR 0142, ENG-1386).
 * Sends scrubbed `CrashReport` payloads (no minidumps, no free text) under `crashReports` consent.
 */
import { rmSync } from "node:fs";
import { join } from "node:path";
import {
  CrashReport,
  SignedCrashReport,
  TELEMETRY_CRASH_UPLOAD_URL,
  TELEMETRY_MAX_REPORT_BYTES,
  TELEMETRY_QUEUE_MAX_AGE_MS,
  TELEMETRY_QUEUE_MAX_BYTES,
  TELEMETRY_REGISTER_URL,
  crashSigningBytes,
  type PerformanceClass,
  type ResolvedConsent,
  type TelemetryChannel,
} from "@polaris/telemetry";
import { sign, toInstallationIdentityPublic } from "@polaris/telemetry/identity";
import { postRegistration } from "@polaris/telemetry/send";
import { Option, Schema } from "effect";
import type { CrashEntry, CrashSink } from "../../crashes/index.ts";
import type { InternetFetch } from "../../net.ts";
import {
  desktopIdentityFiles,
  postTelemetryJson,
  readPrivateFile,
  replacePrivateFile,
  type DesktopIdentityProvider,
} from "./files.ts";
import {
  buildMainCrashReport,
  crashReportFromEntry,
  type DesktopCrashMeta,
  type MainCrashInput,
} from "./scrub.ts";

const HOUR_MS = 60 * 60 * 1000;

const DAY_MS = 24 * HOUR_MS;

const MAX_PER_FLUSH = 12;

const CrashQueueState = Schema.Struct({
  crashes: Schema.Array(CrashReport),
});

type CrashQueueState = typeof CrashQueueState.Type;

const decodeState = Schema.decodeUnknownSync(Schema.fromJsonString(CrashQueueState), {
  onExcessProperty: "error",
});

const decodeSignedCrash = Schema.decodeUnknownSync(SignedCrashReport, {
  onExcessProperty: "error",
});

const decodeErrorStack = Schema.decodeUnknownOption(Schema.Struct({ stack: Schema.String }));

const EMPTY: CrashQueueState = { crashes: [] };

const decoder = new TextDecoder();

const crashKey = (report: CrashReport): string => decoder.decode(crashSigningBytes(report));

const expired = (report: CrashReport, now: number): boolean =>
  Date.parse(report.hour) <= now - TELEMETRY_QUEUE_MAX_AGE_MS;

const fitQueue = (state: CrashQueueState, now: number, maxBytes: number): CrashQueueState => {
  const valid = state.crashes
    .filter((crash) => !expired(crash, now))
    .toSorted((left, right) => left.hour.localeCompare(right.hour));

  let bytes = Buffer.byteLength(JSON.stringify(EMPTY));
  let first = valid.length;

  while (first > 0) {
    const weight =
      Buffer.byteLength(JSON.stringify(valid[first - 1])) + Number(first < valid.length);

    if (bytes + weight > maxBytes) break;
    bytes += weight;
    first -= 1;
  }

  return { crashes: valid.slice(first) };
};

export type DesktopRejectionValue = Error | Schema.Json | undefined;

export interface DesktopCrashDiagnosticsOptions {
  readonly telemetryDir: string;
  readonly appVersion: string;
  readonly channel: TelemetryChannel;
  readonly performanceClass?: PerformanceClass;
  readonly now: () => number;
  readonly request: InternetFetch;
  readonly crashUrl?: string;
  readonly registrationUrl?: string;
  readonly identity?: DesktopIdentityProvider;
  readonly maxQueueBytes?: number;
}

export interface DesktopCrashDiagnostics {
  /** A `CrashSink` for `crashRecorder(...)` in `apps/desktop/src/main/crashes/index.ts`. */
  readonly sink: CrashSink;
  readonly recordMainError: (
    kind: "uncaughtException" | "unhandledRejection",
    error: DesktopRejectionValue
  ) => boolean;
  readonly flush: () => Promise<number>;
  readonly pendingCount: () => number;
  readonly updateConsent: (next: ResolvedConsent) => void;
  readonly clear: () => void;
  readonly stop: () => void;
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

const stackOf = (value: DesktopRejectionValue): string | null =>
  Option.getOrNull(decodeErrorStack(value))?.stack ?? null;

export const createDesktopCrashDiagnostics = (
  options: DesktopCrashDiagnosticsOptions,
  initial: ResolvedConsent
): DesktopCrashDiagnostics => {
  const { telemetryDir, now, request } = options;
  const queuePath = join(telemetryDir, "crashes.json");
  const maxBytes = options.maxQueueBytes ?? TELEMETRY_QUEUE_MAX_BYTES;
  const identity = options.identity ?? desktopIdentityFiles(telemetryDir, now);

  let saved: CrashQueueState | undefined;
  let consent = initial;
  let controller: AbortController | undefined;
  let needsPurge = !initial.tiers.crashReports;
  let failures = 0;
  let retryAt = 0;

  const load = (): CrashQueueState => {
    if (saved !== undefined) return saved;
    const raw = readPrivateFile(queuePath, maxBytes);

    if (raw === undefined) {
      saved = EMPTY;

      return saved;
    }

    try {
      saved = decodeState(raw);
    } catch {
      saved = EMPTY;
    }

    return saved;
  };

  const persist = (state: CrashQueueState): CrashQueueState => {
    replacePrivateFile(queuePath, JSON.stringify(state));
    saved = state;

    return state;
  };

  const purge = () => {
    if (!needsPurge) return;
    saved = undefined;
    rmSync(queuePath, { force: true });
    saved = EMPTY;
    needsPurge = false;
    failures = 0;
    retryAt = 0;
  };

  const enqueue = (report: CrashReport): boolean => {
    purge();

    if (!consent.tiers.crashReports) return false;
    const at = now();

    if (
      expired(report, at) ||
      Buffer.byteLength(JSON.stringify(report)) > TELEMETRY_MAX_REPORT_BYTES
    ) {
      return false;
    }

    const state = load();
    const key = crashKey(report);

    if (state.crashes.some((queued) => crashKey(queued) === key)) return false;
    persist(fitQueue({ crashes: [...state.crashes, report] }, at, maxBytes));

    return true;
  };

  const settle = (report: CrashReport) => {
    const state = load();
    const key = crashKey(report);

    persist(
      fitQueue(
        { crashes: state.crashes.filter((queued) => crashKey(queued) !== key) },
        now(),
        maxBytes
      )
    );
  };

  const backoff = (delay: number) => {
    failures = Math.min(failures + 1, 6);
    retryAt =
      now() +
      Math.min(7 * DAY_MS, Math.max(delay, Math.min(DAY_MS, HOUR_MS * 2 ** (failures - 1))));
  };

  const register = async (
    keys: Awaited<ReturnType<DesktopIdentityProvider["getOrCreate"]>>,
    signal: AbortSignal
  ): Promise<boolean> => {
    if (identity.registered(keys.installationId)) return true;

    const result = await postRegistration(
      request,
      options.registrationUrl ?? TELEMETRY_REGISTER_URL,
      keys,
      signal,
      now
    );

    if (signal.aborted) return false;

    if (result.outcome === "accepted") {
      identity.markRegistered(keys.installationId);

      return true;
    }

    backoff(result.outcome === "retry" ? result.retryAfterMs : DAY_MS);

    return false;
  };

  const sendOne = async (
    report: CrashReport,
    keys: Awaited<ReturnType<DesktopIdentityProvider["getOrCreate"]>>,
    signal: AbortSignal
  ): Promise<"sent" | "discarded" | "stop"> => {
    const signatures = await sign(crashSigningBytes(report), keys);

    if (signal.aborted || !consent.tiers.crashReports || !consent.send) return "stop";

    const body = JSON.stringify(
      decodeSignedCrash({
        identity: toInstallationIdentityPublic(keys),
        report,
        signatures,
      })
    );

    if (Buffer.byteLength(body) > TELEMETRY_MAX_REPORT_BYTES) {
      settle(report);

      return "discarded";
    }

    const result = await postTelemetryJson(
      request,
      options.crashUrl ?? TELEMETRY_CRASH_UPLOAD_URL,
      body,
      signal,
      now(),
      true
    );

    if (signal.aborted) return "stop";

    switch (result.outcome) {
      case "accepted":
        settle(report);
        failures = 0;
        retryAt = 0;

        return "sent";
      case "discard":
        settle(report);

        return "discarded";
      case "not-registered":
        identity.forgetRegistration();
        backoff(0);

        return "stop";
      case "retry":
        backoff(result.retryAfterMs);

        return "stop";
    }
  };

  const sink: CrashSink = (entry: CrashEntry) => {
    if (!consent.tiers.crashReports) return;

    const meta: Mutable<DesktopCrashMeta> = {
      appVersion: options.appVersion,
      channel: options.channel,
      nowMs: now(),
    };

    if (options.performanceClass !== undefined) meta.performanceClass = options.performanceClass;

    const report = crashReportFromEntry(entry, meta);

    if (report !== null) enqueue(report);
  };

  return {
    sink,
    recordMainError: (kind, error) => {
      if (!consent.tiers.crashReports) return false;

      const input: Mutable<MainCrashInput> = {
        tag: kind === "uncaughtException" ? "crash-uncaught" : "crash-unhandled-rejection",
        stack: stackOf(error),
        appVersion: options.appVersion,
        channel: options.channel,
        nowMs: now(),
      };

      if (options.performanceClass !== undefined) input.performanceClass = options.performanceClass;

      const report = buildMainCrashReport(input);

      return report === null ? false : enqueue(report);
    },
    flush: async () => {
      purge();

      if (
        !consent.tiers.crashReports ||
        !consent.send ||
        controller !== undefined ||
        now() < retryAt
      ) {
        return 0;
      }

      const pending = fitQueue(load(), now(), maxBytes).crashes.slice(0, MAX_PER_FLUSH);

      if (pending.length === 0) return 0;

      controller = new AbortController();
      const { signal } = controller;
      let sent = 0;

      try {
        const keys = await identity.getOrCreate();

        if (signal.aborted || !(await register(keys, signal))) return 0;

        for (const report of pending) {
          if (signal.aborted || !consent.tiers.crashReports || !consent.send) break;
          const outcome = await sendOne(report, keys, signal);

          if (outcome === "sent") sent += 1;
          else if (outcome === "stop") break;
        }
      } finally {
        controller = undefined;
      }

      return sent;
    },
    pendingCount: () => {
      purge();

      return consent.tiers.crashReports ? fitQueue(load(), now(), maxBytes).crashes.length : 0;
    },
    updateConsent: (next) => {
      const disabled = !next.tiers.crashReports;

      if (disabled || (consent.send && !next.send)) controller?.abort();

      if (disabled) needsPurge = true;
      consent = next;
      purge();
    },
    clear: () => {
      controller?.abort();
      needsPurge = true;
      purge();
    },
    stop: () => controller?.abort(),
  };
};
