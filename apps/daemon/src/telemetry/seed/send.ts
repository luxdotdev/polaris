/**
 * Signing, adaptive PoW registration and idempotent HTTP delivery for `polaris telemetry seed`
 * (ADR 0142, ENG-1393). Sends through `@polaris/telemetry/send` (`postRegistration`,
 * `queuedRegistration`, `postTelemetry`) with a dedicated seed identity and registration state.
 */
import type { TelemetryInstallationId } from "@polaris/protocol";
import {
  checkPlausible,
  decodeTelemetryReport,
  TELEMETRY_INGEST_URL,
  TELEMETRY_MAX_REPORT_BYTES,
  TELEMETRY_REGISTER_URL,
  type HourlyTelemetryReport,
  type InstallationKeyPair,
  type SignedTelemetryEnvelope,
} from "@polaris/telemetry/report";
import {
  postRegistration,
  postTelemetry,
  queuedRegistration,
  reportQueue,
  type DeliveryResult,
  type SenderIdentity,
  type TelemetryFetch,
} from "@polaris/telemetry/send";
import type { SeedLedger } from "./ledger.ts";

const DEFAULT_MAX_RETRIES = 3;

const BASE_RETRY_MS = 1_000;

const MAX_RETRY_DELAY_MS = 65_000;

export interface SeedSendOptions {
  readonly identity: SenderIdentity;
  readonly ledger: SeedLedger;
  readonly registrationStatePath: string;
  readonly now: () => number;
  readonly checkConsent: () => string | null;
  readonly request?: TelemetryFetch;
  readonly reportUrl?: string;
  readonly registrationUrl?: string;
  readonly registrationBudgetMs?: number;
  readonly maxRetries?: number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly signal?: AbortSignal;
}

export interface SeedSendResult {
  readonly installationId: TelemetryInstallationId;
  readonly sent: number;
  readonly skipped: number;
  readonly conflicts: number;
  readonly rejected: number;
  readonly implausible: number;
  readonly failed: number;
  readonly error: string | null;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise(function sleep(resolve) {
    setTimeout(resolve, ms);
  });

const CONSENT_POLL_MS = 250;

/** Follows the saved consent, which another process writes, for as long as the command sends. */
const watchConsent = (checkConsent: () => string | null) => {
  const controller = new AbortController();
  let blocked: string | null = null;

  const check = () => {
    blocked ??= checkConsent();

    if (blocked !== null) controller.abort(new Error(blocked));

    return blocked;
  };

  const timer = setInterval(check, CONSENT_POLL_MS);

  return {
    check,
    blocked: () => blocked,
    signal: controller.signal,
    stop: () => clearInterval(timer),
  };
};

const observeStatus = (
  request: TelemetryFetch,
  consent: Pick<ReturnType<typeof watchConsent>, "check" | "blocked">
) => {
  let status: number | null = null;

  const wrapped: TelemetryFetch = async (url, init): Promise<Response> => {
    status = null;
    const blocked = consent.check();

    if (blocked !== null) throw new Error(blocked);
    const response = await request(url, init);
    status = response.status;

    return response;
  };

  return { fetch: wrapped, lastStatus: () => status, blocked: consent.blocked };
};

/** Resolves after `sleep`, or at once when the command must stop. */
const stoppable =
  (sleep: (ms: number) => Promise<void>, signal: AbortSignal) =>
  (ms: number): Promise<void> =>
    new Promise(function sleepOrStop(resolve, reject) {
      if (signal.aborted) return resolve();
      signal.addEventListener(
        "abort",
        function stopSleeping() {
          resolve();
        },
        { once: true }
      );
      sleep(ms).then(resolve, reject);
    });

const retryDelay = (attempt: number, retryAfterMs: number): number =>
  Math.min(MAX_RETRY_DELAY_MS, Math.max(retryAfterMs, BASE_RETRY_MS * 2 ** attempt));

interface SendContext {
  readonly identity: SenderIdentity;
  readonly registrationQueue: ReturnType<typeof reportQueue>;
  readonly now: () => number;
  readonly reportUrl: string;
  readonly registrationUrl: string;
  readonly registrationBudgetMs: number | undefined;
  readonly maxRetries: number;
  readonly sleep: (ms: number) => Promise<void>;
  readonly observed: ReturnType<typeof observeStatus>;
  readonly signal: AbortSignal;
}

const ensureRegistered = async (
  keys: InstallationKeyPair,
  ctx: SendContext
): Promise<string | null> => {
  if (ctx.identity.registered(keys.installationId)) return null;

  for (let attempt = 0; attempt <= ctx.maxRetries; attempt += 1) {
    const work = queuedRegistration(
      ctx.registrationQueue,
      keys,
      ctx.now,
      ctx.signal,
      ctx.registrationBudgetMs
    );

    if (work.deferred) {
      return `Seed registration for Installation ID ${keys.installationId} is deferred after exceeding the proof-of-work time budget; retry later.`;
    }

    const result = await postRegistration(
      ctx.observed.fetch,
      ctx.registrationUrl,
      keys,
      ctx.signal,
      ctx.now,
      work
    );

    if (result.outcome === "accepted") {
      ctx.identity.markRegistered(keys.installationId);

      return null;
    }

    const blocked = ctx.observed.blocked();

    if (blocked !== null) return blocked;

    if (result.outcome !== "retry" || attempt === ctx.maxRetries) {
      const status = ctx.observed.lastStatus();

      return status === null
        ? "Could not register seed Installation ID with telemetry ingest."
        : `Telemetry registration failed (HTTP ${status}) for seed Installation ID ${keys.installationId}.`;
    }

    await ctx.sleep(retryDelay(attempt, result.retryAfterMs));
  }

  return "Could not register seed Installation ID with telemetry ingest.";
};

type PostOneOutcome =
  | { readonly kind: "accepted" }
  | { readonly kind: "conflict" }
  | { readonly kind: "rejected" }
  | { readonly kind: "fatal"; readonly message: string };

const classifyDiscard = (status: number | null, installationId: string): PostOneOutcome => {
  if (status === 403) {
    return {
      kind: "fatal",
      message: `Ingest refused seed Reports (HTTP 403) for seed Installation ID ${installationId}. Add this ID to TELEMETRY_SEED_INSTALLATION_IDS and retry.`,
    };
  }

  return status === 409 ? { kind: "conflict" } : { kind: "rejected" };
};

const retryExhaustedMessage = (status: number | null): string =>
  status === null
    ? "Telemetry ingest request failed after retries."
    : `Telemetry ingest returned HTTP ${status} after retries.`;

const handleNotRegistered = async (
  keys: InstallationKeyPair,
  ctx: SendContext,
  alreadyReRegistered: boolean
): Promise<string | null> => {
  if (alreadyReRegistered) {
    return `Ingest reported seed Installation ID ${keys.installationId} as not registered after re-registration.`;
  }

  ctx.identity.forgetRegistration();

  return ensureRegistered(keys, ctx);
};

const postReportWithRetries = async (
  body: string,
  keys: InstallationKeyPair,
  ctx: SendContext
): Promise<PostOneOutcome> => {
  let reRegistered = false;

  for (let attempt = 0; attempt <= ctx.maxRetries; attempt += 1) {
    const result: DeliveryResult = await postTelemetry(
      ctx.observed.fetch,
      ctx.reportUrl,
      body,
      ctx.signal,
      ctx.now(),
      true
    );

    if (result.outcome === "accepted") return { kind: "accepted" };
    const blocked = ctx.observed.blocked();

    if (blocked !== null) return { kind: "fatal", message: blocked };

    if (result.outcome === "discard") {
      return classifyDiscard(ctx.observed.lastStatus(), keys.installationId);
    }

    if (result.outcome === "not-registered") {
      const err = await handleNotRegistered(keys, ctx, reRegistered);

      if (err !== null) return { kind: "fatal", message: err };
      reRegistered = true;
      continue;
    }

    if (result.outcome === "retry" && attempt < ctx.maxRetries) {
      await ctx.sleep(retryDelay(attempt, result.retryAfterMs));
    }
  }

  return { kind: "fatal", message: retryExhaustedMessage(ctx.observed.lastStatus()) };
};

interface MutableSendCounters {
  sent: number;
  skipped: number;
  conflicts: number;
  rejected: number;
  implausible: number;
  failed: number;
  error: string | null;
  registered: boolean;
}

type PreparedBody =
  | { readonly kind: "body"; readonly body: string }
  | { readonly kind: "implausible" }
  | { readonly kind: "oversize" };

const prepareSignedBody = async (
  rawReport: HourlyTelemetryReport,
  keys: InstallationKeyPair,
  nowMs: number,
  signEnvelope: (
    report: ReturnType<typeof decodeTelemetryReport>,
    keys: InstallationKeyPair
  ) => Promise<SignedTelemetryEnvelope>
): Promise<PreparedBody> => {
  const report: HourlyTelemetryReport = { ...rawReport, installationId: keys.installationId };
  const decoded = decodeTelemetryReport(report);

  if (!checkPlausible(decoded, { now: nowMs }).ok) return { kind: "implausible" };

  const body = JSON.stringify(await signEnvelope(decoded, keys));

  if (Buffer.byteLength(body) > TELEMETRY_MAX_REPORT_BYTES) return { kind: "oversize" };

  return { kind: "body", body };
};

const applyOutcome = (
  outcome: PostOneOutcome,
  hour: HourlyTelemetryReport["hour"],
  keys: InstallationKeyPair,
  ledger: SeedLedger,
  counters: MutableSendCounters
): boolean => {
  if (outcome.kind === "accepted") {
    ledger.record(keys.installationId, hour);
    counters.sent += 1;

    return true;
  }

  if (outcome.kind === "conflict") {
    counters.conflicts += 1;

    return true;
  }

  if (outcome.kind === "rejected") {
    counters.rejected += 1;

    return true;
  }

  counters.failed += 1;
  counters.error = outcome.message;

  return false;
};

/**
 * Signs and sends pending seeded Reports via `@polaris/telemetry/send` (`postRegistration`,
 * `queuedRegistration`, `postTelemetry`), persisting each accepted `(installationId, hour)`.
 */
export const sendSeedReports = async (
  reports: ReadonlyArray<HourlyTelemetryReport>,
  options: SeedSendOptions
): Promise<SeedSendResult> => {
  const keys = await options.identity.getOrCreate();
  const consent = watchConsent(options.checkConsent);

  try {
    return await sendWhileConsented(reports, keys, consent, options);
  } finally {
    consent.stop();
  }
};

const sendWhileConsented = async (
  reports: ReadonlyArray<HourlyTelemetryReport>,
  keys: InstallationKeyPair,
  consent: ReturnType<typeof watchConsent>,
  options: SeedSendOptions
): Promise<SeedSendResult> => {
  const observed = observeStatus(options.request ?? fetch, consent);

  const signal =
    options.signal === undefined
      ? consent.signal
      : AbortSignal.any([options.signal, consent.signal]);

  const ctx: SendContext = {
    identity: options.identity,
    registrationQueue: reportQueue(options.registrationStatePath),
    now: options.now,
    reportUrl: options.reportUrl ?? TELEMETRY_INGEST_URL,
    registrationUrl: options.registrationUrl ?? TELEMETRY_REGISTER_URL,
    registrationBudgetMs: options.registrationBudgetMs,
    maxRetries: options.maxRetries ?? DEFAULT_MAX_RETRIES,
    sleep: stoppable(options.sleep ?? defaultSleep, signal),
    observed,
    signal,
  };

  const counters: MutableSendCounters = {
    sent: 0,
    skipped: 0,
    conflicts: 0,
    rejected: 0,
    implausible: 0,
    failed: 0,
    error: null,
    registered: false,
  };

  const { signEnvelope } = await import("@polaris/telemetry/identity");

  for (const rawReport of reports) {
    if (options.ledger.has(keys.installationId, rawReport.hour)) {
      counters.skipped += 1;
      continue;
    }

    const prepared = await prepareSignedBody(rawReport, keys, options.now(), signEnvelope);

    if (prepared.kind === "implausible") {
      counters.implausible += 1;
      continue;
    }

    if (prepared.kind === "oversize") {
      counters.rejected += 1;
      continue;
    }

    if (!counters.registered) {
      const regError = await ensureRegistered(keys, ctx);

      if (regError !== null) {
        counters.failed += 1;
        counters.error = regError;
        break;
      }

      counters.registered = true;
    }

    const outcome = await postReportWithRetries(prepared.body, keys, ctx);

    if (!applyOutcome(outcome, rawReport.hour, keys, options.ledger, counters)) break;
  }

  return {
    installationId: keys.installationId,
    sent: counters.sent,
    skipped: counters.skipped,
    conflicts: counters.conflicts,
    rejected: counters.rejected,
    implausible: counters.implausible,
    failed: counters.failed,
    error: counters.error,
  };
};
