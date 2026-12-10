import type { TelemetryLastReport, TelemetryStatus } from "@polaris/protocol";
import { Schema } from "effect";
import { type ResolvedConsent, telemetryTiersReduced } from "../consent.ts";
import {
  TELEMETRY_INGEST_URL,
  TELEMETRY_MAX_REPORT_BYTES,
  TELEMETRY_REGISTER_URL,
} from "../constants.ts";
import type { InstallationKeyPair } from "../identity/wire.ts";
import type {
  HeartbeatTelemetryReport,
  HourlyTelemetryReport,
  ProfileId,
  TelemetryReport,
} from "../schema.ts";
import type { SenderIdentity } from "./identity.ts";
import { postRegistration, postTelemetry, type TelemetryFetch } from "./http.ts";
import { queuedRegistration } from "./registration.ts";
import { type QueuedReport, queuedReportKey, reportQueue } from "./queue.ts";

export const HOUR_MS = 60 * 60 * 1000;

const DAY_MS = 24 * HOUR_MS;

const MAX_PER_TICK = 12;

interface Backoff {
  readonly failures: number;
  readonly until: number;
}

const nextBackoff = (prior: Backoff | undefined, delay: number, now: number): Backoff => {
  const failures = Math.min((prior?.failures ?? 0) + 1, 6);
  const interval = Math.min(DAY_MS, HOUR_MS * 2 ** (failures - 1));

  return { failures, until: now + Math.min(7 * DAY_MS, Math.max(delay, interval)) };
};

export type ReportDraft =
  | Omit<HourlyTelemetryReport, "installationId">
  | Omit<HeartbeatTelemetryReport, "installationId">;

export interface ReportSource {
  readonly collect: (now: number, heartbeatDue: boolean) => Promise<ReadonlyArray<ReportDraft>>;
  /** Acknowledge a Profile ID only after the Report is durably queued. */
  readonly onProfileQueued?: (id: ProfileId) => void;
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

const withInstallationId = (
  report: QueuedReport,
  installationId: TelemetryReport["installationId"]
): TelemetryReport =>
  report.kind === "heartbeat" ? { ...report, installationId } : { ...report, installationId };

/** The due Reports this tick tries, oldest first; forget backoff entries evicted from the queue. */
export const nextReports = (
  queued: ReadonlyArray<QueuedReport>,
  retries?: { readonly backoffs: Map<string, Backoff>; readonly at: number }
): ReadonlyArray<QueuedReport> => {
  if (retries === undefined || retries.backoffs.size === 0) return queued.slice(0, MAX_PER_TICK);
  const { backoffs, at } = retries;
  const keys = new Set(queued.map(queuedReportKey));

  for (const key of backoffs.keys()) {
    if (!keys.has(key)) backoffs.delete(key);
  }

  return queued
    .filter((report) => (backoffs.get(queuedReportKey(report))?.until ?? 0) <= at)
    .slice(0, MAX_PER_TICK);
};

const reportsEnabled = (consent: ResolvedConsent) =>
  consent.tiers.usageMetrics || (consent.send && consent.tiers.cpuProfiles);

const restrictTiers = (report: ReportDraft, consent: ResolvedConsent): ReportDraft | undefined => {
  if (report.kind === "heartbeat") return consent.tiers.usageMetrics ? report : undefined;
  const { cpuProfileId, errors, ...rest } = report;
  const profile = consent.tiers.cpuProfiles ? cpuProfileId : undefined;

  if (!consent.tiers.usageMetrics) {
    if (profile === undefined) return undefined;
    const { schemaVersion, processKind, origin, channel, appVersion, hour } = report;
    const { os, arch, performanceClass } = report.environment;

    return {
      schemaVersion,
      kind: "hourly",
      processKind,
      origin,
      channel,
      appVersion,
      hour,
      environment: { os, arch, performanceClass, harnesses: [] },
      histograms: {},
      usage: [],
      features: [],
      onboarding: [],
      errors: [],
      cpuProfileId: profile,
    };
  }

  const permitted = { ...rest, errors: consent.tiers.crashReports ? errors : [] };

  return profile === undefined ? permitted : { ...permitted, cpuProfileId: profile };
};

/** One process's queue and sender: collect on its tick, then sign and POST with backoff. */
export const createDelivery = (options: DeliveryOptions, initial: ResolvedConsent) => {
  const { queuePath, now, request = fetch, identity } = options;
  const queue = reportQueue(queuePath);
  let consent = initial;
  let controller: AbortController | undefined;
  let resetPending: ReturnType<typeof identity.reset> | undefined;
  let needsPurge = !reportsEnabled(initial);
  let sharedBackoff: Backoff | undefined;
  const reportBackoffs = new Map<string, Backoff>();

  const purge = () => {
    if (!needsPurge) return;
    queue.clear();
    needsPurge = false;
    sharedBackoff = undefined;
    reportBackoffs.clear();
  };

  const updateConsent = (next: ResolvedConsent) => {
    const reduced = telemetryTiersReduced(consent, next);

    if (reduced || (consent.send && !next.send)) controller?.abort();

    if (!reportsEnabled(next) || reduced) needsPurge = true;
    consent = next;
    purge();
  };

  const backoff = (delay: number) => {
    sharedBackoff = nextBackoff(sharedBackoff, delay, now());
  };

  const register = async (keys: InstallationKeyPair, signal: AbortSignal) => {
    if (identity.registered(keys.installationId)) return true;

    const work = queuedRegistration(queue, keys, now, signal);

    if (work.deferred) return false;

    const result = await postRegistration(
      request,
      options.registrationUrl ?? TELEMETRY_REGISTER_URL,
      keys,
      signal,
      now,
      work
    );

    if (signal.aborted) return false;

    if (result.outcome === "accepted") {
      identity.markRegistered(keys.installationId);

      return true;
    }

    backoff(result.outcome === "retry" ? result.retryAfterMs : DAY_MS);

    return false;
  };

  const settle = (report: QueuedReport, accepted: boolean) => {
    const time = now();

    queue.settle(report, accepted ? new Date(time).toISOString() : null, time);
    reportBackoffs.delete(queuedReportKey(report));
  };

  const sendOne = async (
    report: TelemetryReport,
    keys: InstallationKeyPair,
    signal: AbortSignal
  ) => {
    const allowed = restrictTiers(report, consent);

    if (allowed === undefined) {
      settle(report, false);

      return true;
    }

    const permitted = withInstallationId(allowed, report.installationId);
    const { signEnvelope } = await import("../identity/signatures.ts");
    const body = JSON.stringify(await signEnvelope(permitted, keys));

    if (signal.aborted) return false;

    if (Buffer.byteLength(body) > TELEMETRY_MAX_REPORT_BYTES) {
      settle(report, false);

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
        settle(permitted, true);
        sharedBackoff = undefined;

        return true;
      case "discard":
        settle(report, false);

        return true;
      case "not-registered":
        identity.forgetRegistration();
        backoff(0);

        return false;
      case "retry": {
        if (result.rateLimited) {
          backoff(result.retryAfterMs);

          return false;
        }

        const key = queuedReportKey(report);

        reportBackoffs.set(key, nextBackoff(reportBackoffs.get(key), result.retryAfterMs, now()));

        return true;
      }
    }
  };

  const flush = async (signal: AbortSignal) => {
    const at = now();

    const reports = queue.read(at).reports.filter((report) => {
      if (restrictTiers(report, consent) !== undefined) return true;
      settle(report, false);

      return false;
    });

    const pending = nextReports(reports, { backoffs: reportBackoffs, at });

    if (pending.length === 0 || signal.aborted || !consent.send || at < (sharedBackoff?.until ?? 0))
      return;
    const keys = await identity.getOrCreate();

    if (signal.aborted || !(await register(keys, signal))) return;

    for (const report of pending) {
      if (signal.aborted) break;

      if (report.installationId !== undefined && report.installationId !== keys.installationId)
        settle(report, false);
      else if (!(await sendOne(withInstallationId(report, keys.installationId), keys, signal)))
        break;
    }
  };

  const collect = async (source: ReportSource, signal: AbortSignal) => {
    const at = now();
    const state = queue.read(at);
    const last = state.lastProducedHour;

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

      if (restricted === undefined) continue;
      const profile = restricted.kind === "hourly" ? restricted.cpuProfileId : undefined;

      const alreadyQueued =
        profile !== undefined &&
        [state.last?.report, ...state.reports].some(
          (report) => report?.kind === "hourly" && report.cpuProfileId === profile
        );

      const next = () => {
        if (restricted.kind !== "hourly" || !alreadyQueued) return restricted;
        const { cpuProfileId: _, ...withoutProfile } = restricted;

        return restrictTiers(withoutProfile, consent);
      };

      const report = next();

      const enqueued =
        report !== undefined &&
        queue.enqueue(
          installationId === undefined ? report : withInstallationId(report, installationId),
          now()
        );

      if (profile !== undefined && (alreadyQueued || enqueued)) source.onProfileQueued?.(profile);
    }
  };

  return {
    updateConsent,
    stop: () => controller?.abort(),
    tick: async (source: ReportSource | undefined) => {
      purge();

      if (!reportsEnabled(consent) || controller !== undefined || resetPending !== undefined)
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
      const state = reportsEnabled(consent) ? queue.read(now()) : null;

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
      const last = reportsEnabled(consent) ? queue.read(now()).last : null;

      if (last === null) return null;
      const allowed = restrictTiers(last.report, consent);

      if (allowed === undefined) return null;
      const { installationId } = last.report;

      return {
        sentAt: last.sentAt,
        hour: last.report.hour,
        report: reportJson({
          ...allowed,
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
