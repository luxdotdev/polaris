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
} from "@polaris/protocol";
import {
  type ResolvedConsent,
  type TelemetryBuildContext,
  type TelemetryEnv,
  telemetryTiersReduced,
} from "@polaris/telemetry/consent";
import { AppVersion, toUtcHour } from "@polaris/telemetry/schema";
import { Option, Schema } from "effect";
import type { DeliveryOptions, IdentityRecord } from "@polaris/telemetry/send";
import type { ClientTelemetryBatch } from "../../shared/telemetryContract.ts";
import { clientConsent } from "./consent.ts";
import { onboardingLog } from "./onboarding.ts";
import type { ClientRollup, ReportFacts } from "./rollup.ts";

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
  let rollup: ClientRollup | undefined;
  let rollupLoading: Promise<ClientRollup> | undefined;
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

  // The rollup and the sender load on first use, never at startup or while off (like the Daemon's).
  const loadRollup = () =>
    (rollupLoading ??= import("./rollup.ts").then(({ clientRollup }) => (rollup = clientRollup())));

  // A build whose version isn't a release version (C4's AppVersion) reports nothing.
  const appVersion = Option.getOrUndefined(Schema.decodeUnknownOption(AppVersion)(options.version));

  const collect = async (at: number) => {
    const hour = toUtcHour(at);
    const due = (onboarding?.unreported() ?? []).filter(([, reached]) => reached < hour);

    if (rollupLoading === undefined && due.length === 0) return [];
    const loaded = await loadRollup();

    if (appVersion === undefined) {
      loaded.clear();

      return [];
    }

    for (const [milestone, reached] of due) loaded.milestone(reached, milestone);

    const drafts = loaded.drain(at, {
      channel: options.build.channel,
      appVersion,
      environment: options.environment(),
    });

    onboarding?.markReported(due.map(([milestone]) => milestone));

    return drafts;
  };

  const tick = async () => {
    if (!consent.tiers.usageMetrics) return rollup?.clear();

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

    if (!next.collect) rollup?.clear();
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
    record: async (batch: ClientTelemetryBatch) => {
      if (!collecting()) return;
      const at = now();
      const memoryMb = options.memoryMb();
      const loaded = await loadRollup();
      loaded.record(at, batch, options.refreshHz());
      loaded.memory(at, memoryMb);

      for (const milestone of batch.milestones)
        if (RENDERER_MILESTONES.has(milestone)) onboarding?.reach(milestone);
      onboarding?.active();
    },
    recordErrors: async (errors: Parameters<ClientRollup["recordErrors"]>[1]) => {
      if (!collecting()) return;
      const at = now();
      (await loadRollup()).recordErrors(at, errors);
    },
    startup: async (ms: number) => {
      if (!collecting()) return;
      const at = now();
      onboarding?.active();
      (await loadRollup()).startup(at, ms);
    },
    status: async (): Promise<TelemetryStatus> =>
      consent.tiers.usageMetrics && (delivery !== undefined || existsSync(queuePath))
        ? (await load()).status()
        : disabledStatus(consent),
    lastReport: async (): Promise<TelemetryLastReport | null> =>
      consent.tiers.usageMetrics && (delivery !== undefined || existsSync(queuePath))
        ? (await load()).lastReport(true)
        : null,
    installationIds: async (): Promise<TelemetryInstallationIds> =>
      consent.lockedOff || (delivery === undefined && (await options.identity.read()) === undefined)
        ? { ids: [] }
        : (await load()).ids(),
    resetInstallationIds: async (): Promise<TelemetryInstallationIds> => (await load()).reset(),
    stop: () => {
      stopped = true;
      clearTimeout(timer);
      delivery?.stop();
    },
  };
};

export type ClientTelemetry = ReturnType<typeof createClientTelemetry>;
