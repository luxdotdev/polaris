/**
 * Crash Report sender built on D2's identity store and HTTP transport (ADR 0142, ENG-1386).
 * Signs scrubbed `CrashReport` payloads with C2 hybrid keys and posts to `/api/telemetry/v1/crashes`.
 */
import { dirname } from "node:path";
import {
  SignedCrashReport,
  TELEMETRY_CRASH_UPLOAD_URL,
  TELEMETRY_MAX_REPORT_BYTES,
  TELEMETRY_REGISTER_URL,
  crashSigningBytes,
  type CrashReport,
  type ResolvedConsent,
} from "@polaris/telemetry";
import {
  sign,
  toInstallationIdentityPublic,
  type InstallationKeyPair,
} from "@polaris/telemetry/identity";
import { Schema } from "effect";
import {
  identityFiles,
  postRegistration,
  postTelemetry,
  type TelemetryFetch,
} from "@polaris/telemetry/send";
import { crashQueue, type CrashQueue } from "./crashQueue.ts";

const HOUR_MS = 60 * 60 * 1000;

const DAY_MS = 24 * HOUR_MS;

const MAX_PER_FLUSH = 12;

const decodeSignedCrash = Schema.decodeUnknownSync(SignedCrashReport, {
  onExcessProperty: "error",
});

export interface CrashIdentityProvider {
  readonly getOrCreate: () => Promise<InstallationKeyPair>;
  readonly registered: (id: InstallationKeyPair["installationId"]) => boolean;
  readonly markRegistered: (id: InstallationKeyPair["installationId"]) => void;
  readonly forgetRegistration: () => void;
}

export interface CrashSenderOptions {
  readonly queuePath: string;
  readonly now: () => number;
  readonly request?: TelemetryFetch;
  readonly crashUrl?: string;
  readonly registrationUrl?: string;
  readonly identity?: CrashIdentityProvider;
  readonly maxQueueBytes?: number;
  readonly queue?: CrashQueue;
}

export interface CrashSender {
  readonly record: (report: CrashReport) => boolean;
  readonly flush: () => Promise<number>;
  readonly updateConsent: (next: ResolvedConsent) => void;
  readonly pendingCount: () => number;
  readonly clear: () => void;
  readonly stop: () => void;
}

export const createCrashSender = (
  options: CrashSenderOptions,
  initial: ResolvedConsent
): CrashSender => {
  const { queuePath, now, request = fetch } = options;
  const queue = options.queue ?? crashQueue(queuePath, options.maxQueueBytes);
  const identity = options.identity ?? identityFiles(dirname(queuePath), now);

  let consent = initial;
  let controller: AbortController | undefined;
  let needsPurge = !initial.tiers.crashReports;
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
    const disabled = !next.tiers.crashReports;

    if (disabled || (consent.send && !next.send)) controller?.abort();

    if (disabled) needsPurge = true;
    consent = next;
    purge();
  };

  const backoff = (delay: number) => {
    failures = Math.min(failures + 1, 6);
    retryAt =
      now() +
      Math.min(7 * DAY_MS, Math.max(delay, Math.min(DAY_MS, HOUR_MS * 2 ** (failures - 1))));
  };

  const register = async (keys: InstallationKeyPair, signal: AbortSignal): Promise<boolean> => {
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
    keys: InstallationKeyPair,
    signal: AbortSignal
  ): Promise<"sent" | "discarded" | "stop"> => {
    const signatures = await sign(crashSigningBytes(report), keys);

    if (signal.aborted || !consent.tiers.crashReports || !consent.send) return "stop";

    const envelope = decodeSignedCrash({
      identity: toInstallationIdentityPublic(keys),
      report,
      signatures,
    });

    const body = JSON.stringify(envelope);

    if (Buffer.byteLength(body) > TELEMETRY_MAX_REPORT_BYTES) {
      queue.settle(report, now());

      return "discarded";
    }

    const result = await postTelemetry(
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
        queue.settle(report, now());
        failures = 0;
        retryAt = 0;

        return "sent";
      case "discard":
        queue.settle(report, now());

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

  return {
    record: (report) => {
      purge();

      if (!consent.tiers.crashReports) return false;

      return queue.enqueue(report, now());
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

      const pending = queue.read(now()).slice(0, MAX_PER_FLUSH);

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
    updateConsent,
    pendingCount: () => {
      purge();

      return consent.tiers.crashReports ? queue.read(now()).length : 0;
    },
    clear: () => {
      controller?.abort();
      needsPurge = true;
      purge();
    },
    stop: () => controller?.abort(),
  };
};
