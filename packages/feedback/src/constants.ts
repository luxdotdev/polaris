/**
 * Shared Feedback constants (ADR 0145, ENG-1674).
 */
import { INSTALLATION_POW_DIFFICULTY_BITS } from "@polaris/telemetry/identity";

export const FEEDBACK_SCHEMA_VERSION = 1 as const;

export const FEEDBACK_ORIGIN = "https://polaris.lux.dev";

export const FEEDBACK_INGEST_PATH = "/api/feedback/v1";

export const FEEDBACK_INGEST_URL = `${FEEDBACK_ORIGIN}${FEEDBACK_INGEST_PATH}`;

/** Minimum and maximum character lengths for the Feedback body text (ADR 0145). */
export const FEEDBACK_TEXT_MIN_LENGTH = 1;

export const FEEDBACK_TEXT_MAX_LENGTH = 4_000;

/** Maximum serialized UTF-8 byte length accepted for a `POST /api/feedback/v1` request body. */
export const FEEDBACK_MAX_REQUEST_BYTES = 32_768;

/** Maximum byte length for an opt-in diagnostics bundle referenced by a Feedback submission. */
export const FEEDBACK_MAX_DIAGNOSTICS_BYTES = 2 * 1024 * 1024;

/** Maximum scrubbed log lines carried inside a diagnostics bundle. */
export const FEEDBACK_MAX_DIAGNOSTICS_LOG_LINES = 500;

/** Maximum recent Crash Signatures attached to a diagnostics bundle or reference. */
export const FEEDBACK_MAX_RECENT_CRASH_SIGNATURES = 16;

/** Per-hour rate limits enforced by `POST /api/feedback/v1` (ADR 0145). */
export const FEEDBACK_ANONYMOUS_RATE_LIMIT_PER_HOUR = 5;

export const FEEDBACK_ACCOUNT_RATE_LIMIT_PER_HOUR = 20;

export const FEEDBACK_ANONYMOUS_TOTAL_PER_HOUR = 100;

export const FEEDBACK_CHALLENGE_LIFETIME_MS = 15 * 60 * 1000;

/** R2 retention windows documented in ADR 0145 and /privacy. */
export const FEEDBACK_RETENTION_DAYS = 180;

export const FEEDBACK_DIAGNOSTICS_RETENTION_DAYS = 30;

/** Crash prompt cooldown: at most once per Crash Signature per Host per week (ADR 0145). */
export const FEEDBACK_CRASH_PROMPT_COOLDOWN_DAYS = 7;

/** Default SHA3-256 proof-of-work difficulty reused from `@polaris/telemetry`. */
export const FEEDBACK_POW_DIFFICULTY_BITS = INSTALLATION_POW_DIFFICULTY_BITS;

/** Domain separator keeping Feedback proof-of-work disjoint from Telemetry registration proofs. */
export const FEEDBACK_POW_DOMAIN = "polaris.feedback.pow.v1";

/** Maximum normalized Polaris frames hashed into a Crash Signature. */
export const CRASH_SIGNATURE_MAX_FRAMES = 16;
