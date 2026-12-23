import type { TelemetryLastReport, TelemetryStatus, TelemetryTiers } from "@polaris/protocol";
import { Schema } from "effect";
import { intersectTiers, type ResolvedConsent, telemetryTiersReduced } from "../consent.ts";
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
import { postTelemetry, type TelemetryFetch } from "./http.ts";
import { registerInstallation } from "./registration.ts";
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

/** Whether a Report has data of its own, or was only sent to carry a CPU Profile's pointer. */
const hasMetrics = (report: Omit<HourlyTelemetryReport, "installationId">) => {
  const { histograms, usage, features, onboarding, errors } = report;
  const { idleWakeups, storeSizeMb, droppedFrames, longTasks } = report;

  return (
    Object.keys(histograms).length > 0 ||
    [usage, features, onboarding, errors].some((entries) => entries.length > 0) ||
    [idleWakeups, storeSizeMb, droppedFrames, longTasks].some((count) => count !== undefined)
  );
};

const NO_TIERS: TelemetryTiers = { usageMetrics: false, crashReports: false, cpuProfiles: false };

const restrictTiers = (report: ReportDraft, tiers: TelemetryTiers): ReportDraft | undefined => {
  if (report.kind === "heartbeat") return tiers.usageMetrics ? report : undefined;
  const { cpuProfileId, errors, ...rest } = report;
  const profile = tiers.cpuProfiles ? cpuProfileId : undefined;

  if (!tiers.usageMetrics) {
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

  const permitted = { ...rest, errors: tiers.crashReports ? errors : [] };

  if (cpuProfileId !== undefined && profile === undefined && !hasMetrics(permitted))
    return undefined;

  return profile === undefined ? permitted : { ...permitted, cpuProfileId: profile };
};

const restrictQueued = (report: QueuedReport, tiers: TelemetryTiers): QueuedReport | undefined => {
  const restricted = restrictTiers(report, tiers);

  return restricted === undefined || report.installationId === undefined
    ? restricted
    : withInstallationId(restricted, report.installationId);
};

/** One process's queue and sender: collect on its tick, then sign and POST with backoff. */
export const createDelivery = (options: DeliveryOptions, initial: ResolvedConsent) => {
  const { queuePath, now, request = fetch, identity } = options;
  const queue = reportQueue(queuePath);
  let consent = initial;
  let controller: AbortController | undefined;
  let resetPending: ReturnType<typeof identity.reset> | undefined;
  /** The tiers saved Reports must still be cut down to; undefined once the queue file is. */
  let purgeTo: TelemetryTiers | undefined = initial.tiers;
  /** The tiers that stayed on since the running collection began. */
  let collecting: TelemetryTiers | undefined;
  /** Drafts their source has let go of and the queue hasn't saved yet. */
  let unqueued: Array<ReportDraft> = [];
  let discards = 0;
  let sharedBackoff: Backoff | undefined;
  const reportBackoffs = new Map<string, Backoff>();

  const purge = () => {
    if (purgeTo === undefined) return;
    const tiers = purgeTo;

    if (tiers.usageMetrics || tiers.cpuProfiles) {
      queue.restrict((report) => restrictQueued(report, tiers), now());
    } else {
      queue.clear();
      sharedBackoff = undefined;
      reportBackoffs.clear();
    }

    purgeTo = undefined;
  };

  const discard = () => {
    discards++;
    unqueued = [];
    controller?.abort();
  };

  const updateConsent = (next: ResolvedConsent) => {
    const reduced = telemetryTiersReduced(consent, next);

    if (reduced || (consent.send && !next.send)) controller?.abort();

    if (reduced) {
      purgeTo = intersectTiers(purgeTo ?? consent.tiers, next.tiers);
      unqueued = unqueued.flatMap((draft) => restrictTiers(draft, next.tiers) ?? []);

      if (collecting !== undefined) collecting = intersectTiers(collecting, next.tiers);
    }

    consent = next;
    purge();
  };

  const backoff = (delay: number) => {
    sharedBackoff = nextBackoff(sharedBackoff, delay, now());
  };

  const register = async (keys: InstallationKeyPair, signal: AbortSignal) => {
    const result = await registerInstallation(identity, keys, {
      request,
      url: options.registrationUrl ?? TELEMETRY_REGISTER_URL,
      now,
      signal,
      store: identity.registration ?? queue,
    });

    if (result.outcome === "failed") backoff(result.retryAfterMs);

    return result.outcome === "registered";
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
    const allowed = restrictTiers(report, consent.tiers);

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
      if (restrictTiers(report, consent.tiers) !== undefined) return true;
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

  const enqueue = (draft: ReportDraft, id: TelemetryReport["installationId"] | undefined) => {
    const profile = draft.kind === "hourly" ? draft.cpuProfileId : undefined;
    const { last, reports } = queue.read(now());

    const alreadyQueued =
      profile !== undefined &&
      [last?.report, ...reports].some(
        (report) => report?.kind === "hourly" && report.cpuProfileId === profile
      );

    const report = alreadyQueued
      ? restrictTiers(draft, { ...consent.tiers, cpuProfiles: false })
      : draft;

    const enqueued =
      report !== undefined &&
      queue.enqueue(id === undefined ? report : withInstallationId(report, id), now());

    return alreadyQueued || enqueued ? profile : undefined;
  };

  const collect = async (source: ReportSource) => {
    const at = now();
    const started = discards;
    const last = queue.read(at).lastProducedHour;

    const heartbeatDue =
      unqueued.length === 0 && (last === null || Date.parse(last) + DAY_MS <= at - HOUR_MS);

    collecting = consent.tiers;

    try {
      const drafts = await source.collect(at, heartbeatDue);

      if (discards !== started) return;
      const tiers = collecting;
      unqueued.push(...drafts.flatMap((draft) => restrictTiers(draft, tiers) ?? []));
    } finally {
      collecting = undefined;
    }

    if (unqueued.length === 0) return;
    // Reuse an existing Installation ID without minting; new keys are minted on first send.
    const installationId = await identity.peekId();

    // A draft leaves memory only once the queue has it, so a failed write is retried next tick.
    for (let draft = unqueued[0]; draft !== undefined; draft = unqueued[0]) {
      const queuedProfile = enqueue(draft, installationId);
      unqueued.shift();

      if (queuedProfile !== undefined) source.onProfileQueued?.(queuedProfile);
    }
  };

  return {
    updateConsent,
    stop: discard,
    tick: async (source: ReportSource | undefined) => {
      purge();

      if (!reportsEnabled(consent) || controller !== undefined || resetPending !== undefined)
        return;
      controller = new AbortController();
      const { signal } = controller;

      try {
        if (source !== undefined) await collect(source);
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
      const allowed = restrictTiers(last.report, consent.tiers);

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
      discard();
      purgeTo = NO_TIERS;
      purge();
      resetPending = identity.reset().finally(() => {
        resetPending = undefined;
      });

      return resetPending;
    },
  };
};
