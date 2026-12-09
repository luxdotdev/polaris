/**
 * The Desktop App's own Telemetry Reports (ADR 0142, ENG-1384): process kind `client`, its own
 * Installation ID, D2's shared queue and sender. One timer: the hourly flush. See README.md.
 */
import { rmSync } from "node:fs";
import { join } from "node:path";
import type {
  ProductTelemetrySettings,
  TelemetryInstallationIds,
  TelemetryLastReport,
  TelemetryStatus,
} from "@polaris/protocol";
import {
  type ResolvedConsent,
  type TelemetryBuildContext,
  type TelemetryEnv,
  telemetryTiersReduced,
} from "@polaris/telemetry/consent";
import { toUtcHour } from "@polaris/telemetry/schema";
import type { DeliveryOptions, IdentityRecord } from "@polaris/telemetry/send";
import type { ClientTelemetryBatch } from "../../shared/telemetryContract.ts";
import { clientConsent } from "./consent.ts";
import { onboardingLog } from "./onboarding.ts";
import { clientRollup, type ReportFacts } from "./rollup.ts";

const HOUR_MS = 3_600_000;

const JITTER_LIMIT_MS = 5 * 60_000;

/** Milestones only the renderer can see; the log fires `installed` and the return itself. */
const RENDERER_MILESTONES = new Set([
  "first-host",
  "first-workspace",
  "first-session",
  "first-turn-completed",
]);

export interface ClientTelemetryOptions {
  /** `<userData>/telemetry`: the queue, the registration acknowledgement, the funnel. */
  readonly dir: string;
  readonly settings: () => ProductTelemetrySettings | undefined;
  /** An install from before this release: its onboarding funnel isn't reported. */
  readonly preexisting: boolean;
  readonly env: TelemetryEnv;
  readonly build: TelemetryBuildContext;
  readonly version: string;
  /** Where the Installation ID's keys live: the OS keychain through `SecureStorage`. */
  readonly identity: IdentityRecord;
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

type Delivery = ReturnType<typeof import("@polaris/telemetry/send").createDelivery>;

export const createClientTelemetry = (options: ClientTelemetryOptions) => {
  const now = options.now ?? Date.now;
  const queuePath = join(options.dir, "reports.json");
  const current = () => clientConsent(options.settings(), options.env, options.build);
  let consent = current();
  const rollup = clientRollup();
  let delivery: Delivery | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;

  const onboarding = consent.lockedOff
    ? null
    : onboardingLog({
        path: join(options.dir, "onboarding.json"),
        now,
        preexisting: options.preexisting,
      });

  const load = async () => {
    if (delivery !== undefined) return delivery;
    const { createDelivery, senderIdentity } = await import("@polaris/telemetry/send");

    delivery ??= createDelivery(
      {
        ...options.delivery,
        queuePath,
        now,
        identity: senderIdentity({
          root: options.dir,
          processKind: "client",
          now,
          record: options.identity,
        }),
      },
      consent
    );

    return delivery;
  };

  const facts = (): ReportFacts => ({
    channel: options.build.channel,
    appVersion: options.version,
    environment: options.environment(),
  });

  const collect = async (at: number) => {
    const hour = toUtcHour(at);
    const due = (onboarding?.unreported() ?? []).filter(([, reached]) => reached < hour);

    for (const [milestone, reached] of due) rollup.milestone(reached, milestone);
    const drafts = rollup.drain(at, facts());
    onboarding?.markReported(due.map(([milestone]) => milestone));

    return drafts;
  };

  const tick = async () => {
    if (!consent.tiers.usageMetrics) return rollup.clear();

    try {
      await (await load()).tick({ collect });
    } catch (error) {
      console.warn("polaris: product telemetry tick failed", error);
    }
  };

  const schedule = (delay: number) => {
    if (stopped) return;
    timer = setTimeout(() => {
      void tick().finally(() => schedule(HOUR_MS));
    }, delay);
  };

  const consentChanged = () => {
    const next = current();

    if (delivery === undefined && telemetryTiersReduced(consent, next))
      rmSync(queuePath, { force: true });
    consent = next;
    delivery?.updateConsent(next);

    if (!next.collect) rollup.clear();
  };

  const collecting = () => consent.collect && consent.tiers.usageMetrics;

  if (!consent.lockedOff) {
    const jitter = options.jitterMs ?? Math.floor(Math.random() * JITTER_LIMIT_MS);
    schedule(HOUR_MS - (now() % HOUR_MS) + jitter);
  }

  return {
    consentChanged,
    tick,
    /** One renderer batch; also samples memory, so an idle app adds nothing. */
    record: (batch: ClientTelemetryBatch) => {
      if (!collecting()) return;
      const at = now();
      rollup.record(at, batch, options.refreshHz());
      rollup.memory(at, options.memoryMb());

      for (const milestone of batch.milestones)
        if (RENDERER_MILESTONES.has(milestone)) onboarding?.reach(milestone);
      onboarding?.active();
    },
    recordErrors: (errors: Parameters<typeof rollup.recordErrors>[1]) => {
      if (collecting()) rollup.recordErrors(now(), errors);
    },
    startup: (ms: number) => {
      if (!collecting()) return;
      rollup.startup(now(), ms);
      onboarding?.active();
    },
    status: async (): Promise<TelemetryStatus> =>
      consent.tiers.usageMetrics ? (await load()).status() : disabledStatus(consent),
    lastReport: async (): Promise<TelemetryLastReport | null> =>
      consent.tiers.usageMetrics ? (await load()).lastReport(true) : null,
    installationIds: async (): Promise<TelemetryInstallationIds> =>
      consent.lockedOff ? { ids: [] } : (await load()).ids(),
    resetInstallationIds: async (): Promise<TelemetryInstallationIds> => (await load()).reset(),
    stop: () => {
      stopped = true;
      clearTimeout(timer);
      delivery?.stop();
    },
  };
};

export type ClientTelemetry = ReturnType<typeof createClientTelemetry>;
