/**
 * Signing, registration and idempotent HTTP delivery for `polaris telemetry seed`
 * (ADR 0142, ENG-1393). Reuses D2's identity files and HTTP transport directly without
 * touching the live Daemon's 7-day / 1 MiB `reports.json` queue.
 */
import type { TelemetryInstallationId } from "@polaris/protocol";
import {
  checkPlausible,
  decodeTelemetryReport,
  TELEMETRY_INGEST_URL,
  TELEMETRY_MAX_REPORT_BYTES,
  TELEMETRY_REGISTER_URL,
  type HourlyTelemetryReport,
  type InstallationIdentityPublic,
  type InstallationKeyPair,
  type SignedTelemetryEnvelope,
} from "@polaris/telemetry/report";
import { postTelemetry, type DeliveryResult } from "../send/http.ts";
import type { identityFiles } from "../send/identity.ts";
import type { SeedLedger } from "./ledger.ts";

const DEFAULT_MAX_RETRIES = 3;

const BASE_RETRY_MS = 1_000;

const MAX_RETRY_DELAY_MS = 65_000;

export interface SeedSendOptions {
  readonly identity: ReturnType<typeof identityFiles>;
  readonly ledger: SeedLedger;
  readonly now: () => number;
  readonly request?: typeof fetch;
  readonly reportUrl?: string;
  readonly registrationUrl?: string;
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
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

const toPublicIdentity = (keys: InstallationKeyPair): InstallationIdentityPublic => ({
  installationId: keys.installationId,
  publicKeys: keys.publicKeys,
  pow: keys.pow,
});

const observeStatus = (request: typeof fetch) => {
  let status: number | null = null;

  const wrapped: typeof fetch = Object.assign(
    async (...args: Parameters<typeof fetch>): Promise<Response> => {
      status = null;
      const response = await request(...args);
      status = response.status;

      return response;
    },
    { preconnect: request.preconnect }
  );

  return { fetch: wrapped, lastStatus: () => status };
};

const retryDelay = (attempt: number, retryAfterMs: number): number =>
  Math.min(MAX_RETRY_DELAY_MS, Math.max(retryAfterMs, BASE_RETRY_MS * 2 ** attempt));

interface SendContext {
  readonly identity: ReturnType<typeof identityFiles>;
  readonly now: () => number;
  readonly reportUrl: string;
  readonly registrationUrl: string;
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
  const body = JSON.stringify(toPublicIdentity(keys));

  for (let attempt = 0; attempt <= ctx.maxRetries; attempt += 1) {
    const result = await postTelemetry(
      ctx.observed.fetch,
      ctx.registrationUrl,
      body,
      ctx.signal,
      ctx.now()
    );

    if (result.outcome === "accepted") {
      ctx.identity.markRegistered(keys.installationId);

      return null;
    }

    if (result.outcome !== "retry" || attempt === ctx.maxRetries) {
      const status = ctx.observed.lastStatus();

      return status === null
        ? "Could not register Installation ID with telemetry ingest."
        : `Telemetry registration failed (HTTP ${status}) for Installation ID ${keys.installationId}.`;
    }

    await ctx.sleep(retryDelay(attempt, result.retryAfterMs));
  }

  return "Could not register Installation ID with telemetry ingest.";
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
      message: `Ingest refused seed Reports (HTTP 403) for Installation ID ${installationId}. Add this Installation ID to the ingest seed allowlist and retry.`,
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
    return `Ingest reported Installation ID ${keys.installationId} as not registered after re-registration.`;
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

    if (result.outcome === "discard") {
      return classifyDiscard(ctx.observed.lastStatus(), keys.installationId);
    }

    if (result.outcome === "not-registered") {
      const err = await handleNotRegistered(keys, ctx, reRegistered);

      if (err !== null) return { kind: "fatal", message: err };
      reRegistered = true;
      continue;
    }

    if (result.outcome !== "retry") return { kind: "rejected" };

    if (attempt === ctx.maxRetries) {
      return { kind: "fatal", message: retryExhaustedMessage(ctx.observed.lastStatus()) };
    }

    await ctx.sleep(retryDelay(attempt, result.retryAfterMs));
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
 * Signs and sends pending seeded Reports via D2's identity and HTTP transport,
 * persisting each accepted `(installationId, hour)` to the local seed ledger.
 */
export const sendSeedReports = async (
  reports: ReadonlyArray<HourlyTelemetryReport>,
  options: SeedSendOptions
): Promise<SeedSendResult> => {
  const keys = await options.identity.getOrCreate();
  const observed = observeStatus(options.request ?? fetch);

  const ctx: SendContext = {
    identity: options.identity,
    now: options.now,
    reportUrl: options.reportUrl ?? TELEMETRY_INGEST_URL,
    registrationUrl: options.registrationUrl ?? TELEMETRY_REGISTER_URL,
    maxRetries: options.maxRetries ?? DEFAULT_MAX_RETRIES,
    sleep: options.sleep ?? defaultSleep,
    observed,
    signal: options.signal ?? new AbortController().signal,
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
