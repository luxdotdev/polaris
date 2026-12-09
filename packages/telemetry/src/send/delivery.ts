import type { TelemetryLastReport, TelemetryStatus } from "@polaris/protocol";
import { Schema } from "effect";
import { type ResolvedConsent, telemetryTiersReduced } from "../consent.ts";
import {
  TELEMETRY_INGEST_URL,
  TELEMETRY_MAX_REPORT_BYTES,
  TELEMETRY_REGISTER_URL,
} from "../constants.ts";
import type { InstallationIdentityPublic, InstallationKeyPair } from "../identity/wire.ts";
import type {
  HeartbeatTelemetryReport,
  HourlyTelemetryReport,
  TelemetryReport,
} from "../schema.ts";
import type { SenderIdentity } from "./identity.ts";
import { postTelemetry, type TelemetryFetch } from "./http.ts";
import { type QueuedReport, reportQueue } from "./queue.ts";

export const HOUR_MS = 60 * 60 * 1000;

const DAY_MS = 24 * HOUR_MS;

const MAX_PER_TICK = 12;

export type ReportDraft =
  | Omit<HourlyTelemetryReport, "installationId">
  | Omit<HeartbeatTelemetryReport, "installationId">;

export interface ReportSource {
  readonly collect: (now: number, heartbeatDue: boolean) => Promise<ReadonlyArray<ReportDraft>>;
}

export interface DeliveryOptions {
  readonly queuePath: string;
  /** The Installation ID this process signs with (ADR 0142: one per Client and per Daemon). */
  readonly identity: SenderIdentity;
  readonly now: () => number;
  readonly request?: TelemetryFetch;
  readonly reportUrl?: string;
  readonly registrationUrl?: string;
}

const reportJson = Schema.decodeUnknownSync(Schema.Json);

const toPublicIdentity = (keys: InstallationKeyPair): InstallationIdentityPublic => ({
  installationId: keys.installationId,
  publicKeys: keys.publicKeys,
  pow: keys.pow,
});

const withInstallationId = (
  report: QueuedReport,
  installationId: TelemetryReport["installationId"]
): TelemetryReport =>
  report.kind === "heartbeat" ? { ...report, installationId } : { ...report, installationId };

/**
 * The Reports this tick tries to send, oldest first. The one place that picks what goes next:
 * per-Report retry state belongs here.
 */
export const nextReports = (queued: ReadonlyArray<QueuedReport>): ReadonlyArray<QueuedReport> =>
  queued.slice(0, MAX_PER_TICK);

const restrictTiers = (report: ReportDraft, consent: ResolvedConsent): ReportDraft => {
  if (report.kind === "heartbeat") return report;
  const { cpuProfileId, errors, ...rest } = report;

  const permitted = { ...rest, errors: consent.tiers.crashReports ? errors : [] };

  return consent.tiers.cpuProfiles && cpuProfileId !== undefined
    ? { ...permitted, cpuProfileId }
    : permitted;
};

/** One process's queue and sender: collect on its tick, then sign and POST with backoff. */
export const createDelivery = (options: DeliveryOptions, initial: ResolvedConsent) => {
  const { queuePath, now, request = fetch, identity } = options;
  const queue = reportQueue(queuePath);
  let consent = initial;
  let controller: AbortController | undefined;
  let resetPending: ReturnType<typeof identity.reset> | undefined;
  let needsPurge = !initial.tiers.usageMetrics;
  let failures = 0;
  let retryAt = 0;

  const purge = () => {
    if (!needsPurge) return;
    queue.clear();
    needsPurge = false;
    failures = 0;
    retryAt = 0;
  };

  const updateConsent = (next: ResolvedConsent) => {
    const reduced = telemetryTiersReduced(consent, next);

    if (reduced || (consent.send && !next.send)) controller?.abort();

    if (!next.tiers.usageMetrics || reduced) needsPurge = true;
    consent = next;
    purge();
  };

  const backoff = (delay: number) => {
    failures = Math.min(failures + 1, 6);
    retryAt =
      now() +
      Math.min(7 * DAY_MS, Math.max(delay, Math.min(DAY_MS, HOUR_MS * 2 ** (failures - 1))));
  };

  const register = async (keys: InstallationKeyPair, signal: AbortSignal) => {
    if (identity.registered(keys.installationId)) return true;

    const result = await postTelemetry(
      request,
      options.registrationUrl ?? TELEMETRY_REGISTER_URL,
      JSON.stringify(toPublicIdentity(keys)),
      signal,
      now()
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
    report: TelemetryReport,
    keys: InstallationKeyPair,
    signal: AbortSignal
  ) => {
    const permitted = withInstallationId(restrictTiers(report, consent), report.installationId);
    const { signEnvelope } = await import("../identity/signatures.ts");
    const body = JSON.stringify(await signEnvelope(permitted, keys));

    if (signal.aborted) return false;

    if (Buffer.byteLength(body) > TELEMETRY_MAX_REPORT_BYTES) {
      queue.settle(report, null, now());

      return true;
    }

    const result = await postTelemetry(
      request,
      options.reportUrl ?? TELEMETRY_INGEST_URL,
      body,
      signal,
      now(),
      true
    );

    if (signal.aborted) return false;

    switch (result.outcome) {
      case "accepted":
        queue.settle(permitted, new Date(now()).toISOString(), now());
        failures = 0;
        retryAt = 0;

        return true;
      case "discard":
        queue.settle(report, null, now());

        return true;
      case "not-registered":
        identity.forgetRegistration();
        backoff(0);

        return false;
      case "retry":
        backoff(result.retryAfterMs);

        return false;
    }
  };

  const flush = async (signal: AbortSignal) => {
    const pending = nextReports(queue.read(now()).reports);

    if (pending.length === 0 || signal.aborted || !consent.send || now() < retryAt) return;
    const keys = await identity.getOrCreate();

    if (signal.aborted || !(await register(keys, signal))) return;

    for (const report of pending) {
      if (signal.aborted) break;

      if (report.installationId !== undefined && report.installationId !== keys.installationId)
        queue.settle(report, null, now());
      else if (!(await sendOne(withInstallationId(report, keys.installationId), keys, signal)))
        break;
    }
  };

  const collect = async (source: ReportSource, signal: AbortSignal) => {
    const at = now();
    const last = queue.read(at).lastProducedHour;

    const drafts = await source.collect(
      at,
      last === null || Date.parse(last) + DAY_MS <= at - HOUR_MS
    );

    if (drafts.length === 0 || signal.aborted) return;
    // Reuse an existing Installation ID without minting; new keys are minted on first send.
    const installationId = await identity.peekId();

    if (signal.aborted) return;

    for (const draft of drafts) {
      const restricted = restrictTiers(draft, consent);
      queue.enqueue(
        installationId === undefined ? restricted : withInstallationId(restricted, installationId),
        now()
      );
    }
  };

  return {
    updateConsent,
    stop: () => controller?.abort(),
    tick: async (source: ReportSource | undefined) => {
      purge();

      if (!consent.tiers.usageMetrics || controller !== undefined || resetPending !== undefined)
        return;
      controller = new AbortController();
      const { signal } = controller;

      try {
        if (source !== undefined) await collect(source, signal);
        await flush(signal);
      } finally {
        controller = undefined;
      }
    },
    status: (): TelemetryStatus => {
      purge();
      const state = consent.tiers.usageMetrics ? queue.read(now()) : null;

      return {
        state: consent.state,
        reason: consent.reason,
        tiers: consent.tiers,
        lockedOff: consent.lockedOff,
        lastReportHour: state?.lastSentHour ?? null,
        queuedReports: state?.reports.length ?? 0,
      };
    },
    lastReport: (includeId: boolean): TelemetryLastReport | null => {
      purge();
      const last = consent.tiers.usageMetrics ? queue.read(now()).last : null;

      if (last === null) return null;
      const { installationId, ...preview } = last.report;

      return {
        sentAt: last.sentAt,
        hour: last.report.hour,
        report: reportJson({
          ...preview,
          installationId: includeId
            ? (installationId ?? "(assigned on first send)")
            : "(shown on your computer)",
        }),
      };
    },
    ids: identity.ids,
    reset: () => {
      if (resetPending !== undefined) return resetPending;
      controller?.abort();
      needsPurge = true;
      purge();
      resetPending = identity.reset().finally(() => {
        resetPending = undefined;
      });

      return resetPending;
    },
  };
};
