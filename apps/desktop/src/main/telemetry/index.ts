/**
 * The Desktop App's own Telemetry Reports (ADR 0142, ENG-1384): process kind `client`, its own
 * Installation ID, D2's shared queue and sender. One timer: the hourly flush. See README.md.
 */
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import type {
  ProductTelemetrySettings,
  TelemetryInstallationIds,
  TelemetryLastReport,
  TelemetryStatus,
  TelemetryTiers,
} from "@polaris/protocol";
import {
  intersectTiers,
  type ResolvedConsent,
  type TelemetryBuildContext,
  type TelemetryChannel,
  type TelemetryEnv,
  telemetryTiersReduced,
} from "@polaris/telemetry/consent";
import { TELEMETRY_MAX_REPORT_BYTES } from "@polaris/telemetry/report";
import {
  AppVersion,
  HourlyTelemetryReport,
  toUtcHour,
  type ProfileId,
  type UtcHour,
} from "@polaris/telemetry/schema";
import { Option, Schema } from "effect";
import type { DeliveryOptions, SenderIdentity } from "@polaris/telemetry/send";
import type { ClientTelemetryBatch } from "../../shared/telemetryContract.ts";
import { clientConsent } from "./consent.ts";
import type { BudgetSample } from "@polaris/telemetry/profileBudget";
import type { DesktopProfileResult } from "./diagnostics/profile.ts";
import { onboardingLog } from "./onboarding.ts";
import { emptyClientDraft, type ClientReportDraft, type ReportFacts } from "./reportDraft.ts";
import type { ClientRollup } from "./rollup.ts";

const HOUR_MS = 3_600_000;

const JITTER_LIMIT_MS = 5 * 60_000;

/** Milestones only the renderer can see; the log fires `installed` and the return itself. */
const RENDERER_MILESTONES = new Set([
  "first-host",
  "first-workspace",
  "first-session",
  "first-turn-completed",
]);

export interface ClientTelemetryDiagnostics {
  readonly flushCrashes: () => Promise<number>;
  readonly reportBudgetBreach: (sample: BudgetSample) => Promise<DesktopProfileResult>;
  readonly peekProfileForReport: (hour: UtcHour) => Promise<ProfileId | null>;
  readonly profileQueued: (id: ProfileId) => void;
  readonly reset: () => void;
}

const { installationId: _installationId, ...draftFields } = HourlyTelemetryReport.fields;

const isClientDraft = Schema.is(Schema.Struct(draftFields));

export interface ClientTelemetryOptions {
  /** `<userData>/telemetry`: the queue, the registration acknowledgement, the funnel. */
  readonly dir: string;
  readonly settings: () => ProductTelemetrySettings | undefined;
  /** An install from before this release: its onboarding funnel isn't reported. */
  readonly preexisting: boolean;
  readonly env: TelemetryEnv;
  readonly build: TelemetryBuildContext;
  readonly version: string;
  readonly channel?: () => TelemetryChannel | undefined;
  /** Where the Installation ID's keys live: the OS keychain through `SecureStorage`. */
  readonly identity: SenderIdentity;
  readonly diagnostics?: ClientTelemetryDiagnostics;
  readonly environment: () => ReportFacts["environment"];
  /** Main plus renderer resident memory, in MB. */
  readonly memoryMb: () => number;
  readonly refreshHz: () => number;
  readonly now?: () => number;
  /** How Reports travel: main's `internetFetch`, or a fake ingest in tests. */
  readonly delivery: Pick<DeliveryOptions, "request" | "reportUrl" | "registrationUrl">;
  readonly jitterMs?: number;
}

const disabledStatus = (consent: ResolvedConsent): TelemetryStatus => ({
  state: consent.state,
  reason: consent.reason,
  tiers: consent.tiers,
  lockedOff: consent.lockedOff,
  lastReportHour: null,
  queuedReports: 0,
});

const queueKept = (tiers: TelemetryTiers) => tiers.usageMetrics || tiers.cpuProfiles;

type Delivery = ReturnType<typeof import("@polaris/telemetry/send").createDelivery>;

export const createClientTelemetry = (options: ClientTelemetryOptions) => {
  const now = options.now ?? Date.now;
  const queuePath = join(options.dir, "reports.json");
  const channel = () => options.channel?.() ?? options.build.channel;

  const current = () =>
    clientConsent(options.settings(), options.env, { ...options.build, channel: channel() });

  let consent = current();
  let rollup: ClientRollup | undefined;
  let rollupLoading: Promise<ClientRollup> | undefined;
  let delivery: Delivery | undefined;
  /** What the queue file must be cut down to before a sender has loaded to do it. */
  let purgeTo: TelemetryTiers | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let generation = 0;
  let resetting: Promise<TelemetryInstallationIds> | undefined;
  const valid = (at: number) => !stopped && resetting === undefined && generation === at;
  const { diagnostics } = options;

  const onboarding = consent.lockedOff
    ? null
    : onboardingLog({
        path: join(options.dir, "onboarding.json"),
        now,
        preexisting: options.preexisting,
      });

  const load = async () => {
    if (delivery !== undefined) return delivery;
    const { createDelivery } = await import("@polaris/telemetry/send");

    if (delivery !== undefined) return delivery;
    delivery = createDelivery(
      {
        ...options.delivery,
        queuePath,
        now,
        identity: options.identity,
      },
      { ...consent, tiers: purgeTo ?? consent.tiers }
    );
    // The sender owns the purge from here, and retries it if this one fails.
    purgeTo = undefined;
    delivery.updateConsent(consent);

    return delivery;
  };

  // The rollup and the sender load on first use, never at startup or while off (like the Daemon's).
  const loadRollup = () =>
    (rollupLoading ??= import("./rollup.ts").then(({ clientRollup }) => (rollup = clientRollup())));

  // A build whose version isn't a release version (C4's AppVersion) reports nothing.
  const appVersion = Option.getOrUndefined(Schema.decodeUnknownOption(AppVersion)(options.version));

  const collectUsage = async (at: number, facts: ReportFacts, expected: number) => {
    const hour = toUtcHour(at);
    const due = (onboarding?.unreported() ?? []).filter(([, reached]) => reached < hour);

    if (rollupLoading === undefined && due.length === 0) return [];
    const loaded = await loadRollup();

    if (!valid(expected)) return [];

    for (const [milestone, reached] of due) loaded.milestone(reached, milestone);
    const drafts = loaded.drain(at, facts);
    onboarding?.markReported(due.map(([milestone]) => milestone));

    return drafts.filter(isClientDraft);
  };

  const profilesSending = () => consent.send && consent.tiers.cpuProfiles;
  const crashesSending = () => consent.send && consent.tiers.crashReports;

  const withProfile = async (
    at: number,
    drafts: ReadonlyArray<ClientReportDraft>,
    facts: ReportFacts,
    expected: number
  ) => {
    if (diagnostics === undefined || !profilesSending() || !valid(expected)) return drafts;
    const hour = toUtcHour(at - HOUR_MS);
    const last = delivery?.lastReport(false)?.hour;

    if (last !== undefined && last >= hour) return drafts;

    const id = await diagnostics.peekProfileForReport(hour);

    if (!valid(expected) || id === null) return drafts;

    const empty = emptyClientDraft(hour, facts);
    const linked = { ...(drafts.find((draft) => draft.hour === hour) ?? empty), cpuProfileId: id };

    const draft =
      isClientDraft(linked) &&
      Buffer.byteLength(JSON.stringify(linked)) <= TELEMETRY_MAX_REPORT_BYTES
        ? linked
        : { ...empty, cpuProfileId: id };

    if (!isClientDraft(draft)) return drafts;

    return [...drafts.filter((other) => other.hour !== hour), draft];
  };

  const collect = async (at: number, expected: number) => {
    if (!valid(expected)) return [];

    if (appVersion === undefined) {
      rollup?.clear();

      return [];
    }

    const facts = { appVersion, channel: channel(), environment: options.environment() };
    const drafts = consent.tiers.usageMetrics ? await collectUsage(at, facts, expected) : [];

    return withProfile(at, drafts, facts, expected);
  };

  const warn = (error: Error) => console.warn("polaris: product telemetry failed", error);

  const tick = async () => {
    const expected = generation;

    if (!valid(expected)) return;
    const crashes = crashesSending() ? diagnostics?.flushCrashes().catch(warn) : undefined;

    try {
      if (consent.tiers.usageMetrics || profilesSending()) {
        const sender = await load();

        if (valid(expected))
          await sender.tick({
            collect: (at) => collect(at, expected),
            onProfileQueued: (id) => {
              if (valid(expected)) diagnostics?.profileQueued(id);
            },
          });
      }
    } catch (error) {
      console.warn("polaris: product telemetry tick failed", error);
    } finally {
      await crashes;
    }
  };

  const shouldTick = () => consent.tiers.usageMetrics || profilesSending() || crashesSending();

  const schedule = () => {
    clearTimeout(timer);

    if (stopped || !shouldTick()) return;
    const jitter = options.jitterMs ?? Math.floor(Math.random() * JITTER_LIMIT_MS);
    timer = setTimeout(
      () => {
        void tick().finally(schedule);
      },
      HOUR_MS - (now() % HOUR_MS) + jitter
    );
    timer.unref();
  };

  /** Applies a withdrawal no sender is loaded for: delete the file, or load one to rewrite it. */
  const purgeUnloaded = () => {
    if (purgeTo === undefined || !existsSync(queuePath)) return;

    if (queueKept(purgeTo)) {
      void load().catch(warn);

      return;
    }

    rmSync(queuePath, { force: true });
    purgeTo = undefined;
  };

  const consentChanged = () => {
    const next = current();
    const reduced = telemetryTiersReduced(consent, next);

    if (
      consent.state === next.state &&
      consent.reason === next.reason &&
      !reduced &&
      !telemetryTiersReduced(next, consent)
    )
      return;
    const wasScheduled = shouldTick();

    if (reduced || (consent.send && !next.send)) generation += 1;

    if (delivery === undefined && reduced)
      purgeTo = intersectTiers(purgeTo ?? consent.tiers, next.tiers);
    consent = next;
    purgeUnloaded();
    delivery?.updateConsent(next);

    if (!next.tiers.usageMetrics) rollup?.clear();

    if (wasScheduled !== shouldTick()) schedule();
  };

  const collecting = () => consent.collect && consent.tiers.usageMetrics;
  const sendingReports = () => consent.tiers.usageMetrics || profilesSending();

  const observeBudget = (batch: ClientTelemetryBatch) => {
    if (diagnostics === undefined || !profilesSending()) return;
    const workspace = Math.max(0, ...batch.workspaceSwitchMs);
    const frame = Math.max(0, ...batch.longFrames);

    if (workspace > 0)
      void diagnostics
        .reportBudgetBreach({ metric: "workspace-switch", observedMs: workspace })
        .catch(warn);

    if (frame > 0)
      void diagnostics
        .reportBudgetBreach({ metric: "frame-budget", observedMs: frame })
        .catch(warn);
  };

  schedule();

  return {
    consentChanged,
    tick,
    /** One renderer batch; also samples memory, so an idle app adds nothing. */
    record: async (batch: ClientTelemetryBatch) => {
      const expected = generation;

      if (!valid(expected)) return;
      observeBudget(batch);

      if (!collecting()) return;
      const at = now();
      const memoryMb = options.memoryMb();
      const loaded = await loadRollup();

      if (!valid(expected)) return;
      loaded.record(at, batch, options.refreshHz());
      loaded.memory(at, memoryMb);

      for (const milestone of batch.milestones)
        if (RENDERER_MILESTONES.has(milestone)) onboarding?.reach(milestone);
      onboarding?.active();
    },
    recordErrors: async (errors: Parameters<ClientRollup["recordErrors"]>[1]) => {
      const expected = generation;

      if (!collecting() || !valid(expected)) return;
      const at = now();
      const loaded = await loadRollup();

      if (valid(expected)) loaded.recordErrors(at, errors);
    },
    startup: async (ms: number) => {
      const expected = generation;

      if (!collecting() || !valid(expected)) return;
      const at = now();
      const loaded = await loadRollup();

      if (!valid(expected)) return;
      onboarding?.active();
      loaded.startup(at, ms);
    },
    status: async (): Promise<TelemetryStatus> =>
      sendingReports() && (delivery !== undefined || existsSync(queuePath))
        ? (await load()).status()
        : disabledStatus(consent),
    lastReport: async (): Promise<TelemetryLastReport | null> =>
      sendingReports() && (delivery !== undefined || existsSync(queuePath))
        ? (await load()).lastReport(true)
        : null,
    installationIds: async (): Promise<TelemetryInstallationIds> =>
      consent.lockedOff ? { ids: [] } : options.identity.ids(),
    resetInstallationIds: async (): Promise<TelemetryInstallationIds> => {
      if (resetting !== undefined) return resetting;
      generation += 1;
      diagnostics?.reset();
      rollup?.clear();
      delivery?.stop();
      resetting = load()
        .then((sender) => sender.reset())
        .finally(() => {
          resetting = undefined;
        });

      return resetting;
    },
    stop: () => {
      stopped = true;
      clearTimeout(timer);
      delivery?.stop();
    },
  };
};

export type ClientTelemetry = ReturnType<typeof createClientTelemetry>;
