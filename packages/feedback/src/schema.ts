/**
 * Wire schemas for `POST /api/feedback/v1` (ADR 0150, ENG-1674):
 * Request body, accepted response, wire error bodies, and typed Effect errors.
 * Never carries an Installation ID.
 */
import { TelemetryChannel } from "@polaris/telemetry/consent";
import { InstallationProofOfWork, RegistrationDifficulty } from "@polaris/telemetry/identity";
import { PerformanceClass } from "@polaris/telemetry/performanceClass";
import { AppVersion, NonNegInt, TelemetryArch, TelemetryOs } from "@polaris/telemetry/schema";
import { Match, Schema } from "effect";
import {
  FEEDBACK_MAX_DIAGNOSTICS_BYTES,
  FEEDBACK_MAX_DIAGNOSTICS_LOG_LINES,
  FEEDBACK_MAX_RECENT_CRASH_SIGNATURES,
  FEEDBACK_SCHEMA_VERSION,
  FEEDBACK_TEXT_MAX_LENGTH,
  FEEDBACK_TEXT_MIN_LENGTH,
} from "./constants.ts";
import { CrashSignature } from "./crashSignature.ts";

export { TelemetryChannel as FeedbackChannel } from "@polaris/telemetry/consent";

export { PerformanceClass } from "@polaris/telemetry/performanceClass";

export { AppVersion, TelemetryArch, TelemetryOs } from "@polaris/telemetry/schema";

/** Proof-of-work stamp schema reused directly from `@polaris/telemetry`. */
export const FeedbackProofOfWork = InstallationProofOfWork;

export type FeedbackProofOfWork = InstallationProofOfWork;

/** Opaque URL-safe identifier assigned by `POST /api/feedback/v1` to one Feedback submission. */
export const FeedbackId = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9_-]{7,63}$/)
).pipe(Schema.brand("FeedbackId"));

export type FeedbackId = typeof FeedbackId.Type;

const ISO_TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;

const isValidIsoTimestamp = (value: string): boolean => {
  if (!ISO_TIMESTAMP_PATTERN.test(value)) return false;
  const parsed = Date.parse(value);

  if (Number.isNaN(parsed)) return false;
  const date = new Date(parsed);

  const expected = value.includes(".")
    ? date.toISOString()
    : date.toISOString().replace(/\.\d{3}Z$/, "Z");

  const normalized = value.replace(
    /\.(\d{1,2})Z$/,
    (_match, ms: string) => `.${ms.padEnd(3, "0")}Z`
  );

  return expected === normalized;
};

/** Validated UTC ISO-8601 timestamp (`YYYY-MM-DDTHH:MM:SS(.sss)?Z`). */
export const IsoTimestamp = Schema.String.check(
  Schema.isPattern(ISO_TIMESTAMP_PATTERN),
  Schema.makeFilter(isValidIsoTimestamp)
);

export type IsoTimestamp = typeof IsoTimestamp.Type;

/** Lowercase 64-character SHA-256 hex digest. */
export const Sha256Hex = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/));

export type Sha256Hex = typeof Sha256Hex.Type;

/** Feedback message text: 1..4000 characters, never whitespace-only (ADR 0150). */
export const FeedbackText = Schema.String.check(
  Schema.isMinLength(FEEDBACK_TEXT_MIN_LENGTH),
  Schema.isMaxLength(FEEDBACK_TEXT_MAX_LENGTH),
  Schema.makeFilter((value) => value.trim().length > 0)
);

export type FeedbackText = typeof FeedbackText.Type;

/** Compact EdDSA JWT statement issued by the Polaris Cloud Account Server (`auth.polaris.lux.dev`). */
export const AccountStatementJwt = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9_-]{1,2048}\.[A-Za-z0-9_-]{1,4096}\.[A-Za-z0-9_-]{1,1024}$/)
);

export type AccountStatementJwt = typeof AccountStatementJwt.Type;

/** Anonymous sender: carries zero identity fields (ADR 0150). */
export const FeedbackSenderAnonymous = Schema.Struct({
  kind: Schema.Literal("anonymous"),
});

export type FeedbackSenderAnonymous = typeof FeedbackSenderAnonymous.Type;

/** Account-signed sender: verified server-side against the Account Server's JWKS. */
export const FeedbackSenderAccount = Schema.Struct({
  kind: Schema.Literal("account"),
  statement: AccountStatementJwt,
});

export type FeedbackSenderAccount = typeof FeedbackSenderAccount.Type;

/** Who sent the Feedback: either Account-signed or strictly anonymous. */
export const FeedbackSenderIdentity = Schema.Union([
  FeedbackSenderAnonymous,
  FeedbackSenderAccount,
]);

export type FeedbackSenderIdentity = typeof FeedbackSenderIdentity.Type;

export const FEEDBACK_CLIENTS = ["desktop", "mobile"] as const;

export const FeedbackClient = Schema.Literals(FEEDBACK_CLIENTS);

export type FeedbackClient = typeof FeedbackClient.Type;

/** Polaris view or surface from which the Feedback dialog was opened. */
export const FEEDBACK_VIEWS = [
  "orchestrate",
  "review",
  "edit",
  "constellation",
  "data",
  "traces",
  "requests",
  "vulnerabilities",
  "exposure",
  "settings",
  "onboarding",
  "other",
] as const;

export const FeedbackView = Schema.Literals(FEEDBACK_VIEWS);

export type FeedbackView = typeof FeedbackView.Type;

/**
 * Always-sent context fields shown in the dialog's "What's sent" disclosure (ADR 0150):
 * Version, Channel, platform (client, OS, arch), Performance Class and current view.
 */
export const FeedbackContext = Schema.Struct({
  appVersion: AppVersion,
  channel: TelemetryChannel,
  client: FeedbackClient,
  os: TelemetryOs,
  arch: TelemetryArch,
  performanceClass: PerformanceClass,
  view: FeedbackView,
});

export type FeedbackContext = typeof FeedbackContext.Type;

/** Opaque hex identifier for an opt-in diagnostics bundle stored in R2 (30-day retention). */
export const DiagnosticsBundleId = Schema.String.check(Schema.isPattern(/^[0-9a-f]{32,64}$/)).pipe(
  Schema.brand("DiagnosticsBundleId")
);

export type DiagnosticsBundleId = typeof DiagnosticsBundleId.Type;

/** Opt-in diagnostics bundle reference carried on a `POST /api/feedback/v1` request. */
export const DiagnosticsBundleRef = Schema.Struct({
  bundleId: DiagnosticsBundleId,
  sha256Hex: Sha256Hex,
  byteLength: Schema.Int.check(
    Schema.isBetween({ minimum: 1, maximum: FEEDBACK_MAX_DIAGNOSTICS_BYTES })
  ),
  recentCrashSignatures: Schema.optionalKey(
    Schema.Array(CrashSignature).check(Schema.isMaxLength(FEEDBACK_MAX_RECENT_CRASH_SIGNATURES))
  ),
});

export type DiagnosticsBundleRef = typeof DiagnosticsBundleRef.Type;

/** Scrubbed diagnostics payload stored as JSON in R2 for 30 days (ADR 0150). */
export const DiagnosticsBundle = Schema.Struct({
  schemaVersion: Schema.Literal(FEEDBACK_SCHEMA_VERSION),
  logTail: Schema.Array(Schema.String.check(Schema.isMaxLength(2_000))).check(
    Schema.isMaxLength(FEEDBACK_MAX_DIAGNOSTICS_LOG_LINES)
  ),
  recentCrashSignatures: Schema.Array(CrashSignature).check(
    Schema.isMaxLength(FEEDBACK_MAX_RECENT_CRASH_SIGNATURES)
  ),
});

export type DiagnosticsBundle = typeof DiagnosticsBundle.Type;

/**
 * Who reported the Crash Signature: the app or the Daemon on the sender's own computer, or another
 * Host, which picks the signature it reports (V-455).
 */
export const CrashOrigin = Schema.Literals(["this-computer", "host"]);

export type CrashOrigin = typeof CrashOrigin.Type;

/**
 * Request body of `POST /api/feedback/v1` (ADR 0150).
 * Never carries an Installation ID.
 */
export const FeedbackRequest = Schema.Struct({
  schemaVersion: Schema.Literal(FEEDBACK_SCHEMA_VERSION),
  text: FeedbackText,
  sender: FeedbackSenderIdentity,
  context: FeedbackContext,
  crashSignature: Schema.optionalKey(CrashSignature),
  crashOrigin: Schema.optionalKey(CrashOrigin),
  diagnostics: Schema.optionalKey(DiagnosticsBundleRef),
  submittedAt: IsoTimestamp,
  pow: FeedbackProofOfWork,
});

export type FeedbackRequest = typeof FeedbackRequest.Type;

/** Success response body returned by `POST /api/feedback/v1` (HTTP 202 Accepted). */
export const FeedbackAccepted = Schema.Struct({
  id: FeedbackId,
});

export type FeedbackAccepted = typeof FeedbackAccepted.Type;

export const FEEDBACK_ERROR_CODES = [
  "rate_limited",
  "too_long",
  "bad_proof",
  "invalid",
  "unavailable",
] as const;

export const FeedbackErrorCode = Schema.Literals(FEEDBACK_ERROR_CODES);

export type FeedbackErrorCode = typeof FeedbackErrorCode.Type;

const WireErrorBase = {
  error: Schema.String,
  fix: Schema.String,
  docs: Schema.optionalKey(Schema.String),
};

export const FeedbackRateLimitedBody = Schema.Struct({
  ...WireErrorBase,
  code: Schema.Literal("rate_limited"),
  retryAfterSeconds: NonNegInt,
});

export type FeedbackRateLimitedBody = typeof FeedbackRateLimitedBody.Type;

export const FeedbackTooLongBody = Schema.Struct({
  ...WireErrorBase,
  code: Schema.Literal("too_long"),
  maxLength: NonNegInt,
});

export type FeedbackTooLongBody = typeof FeedbackTooLongBody.Type;

export const FeedbackBadProofBody = Schema.Struct({
  ...WireErrorBase,
  code: Schema.Literal("bad_proof"),
  requiredDifficultyBits: Schema.optionalKey(RegistrationDifficulty),
});

export type FeedbackBadProofBody = typeof FeedbackBadProofBody.Type;

export const FeedbackInvalidBody = Schema.Struct({
  ...WireErrorBase,
  code: Schema.Literal("invalid"),
  field: Schema.optionalKey(Schema.String),
});

export type FeedbackInvalidBody = typeof FeedbackInvalidBody.Type;

export const FeedbackUnavailableBody = Schema.Struct({
  ...WireErrorBase,
  code: Schema.Literal("unavailable"),
  retryAfterSeconds: Schema.optionalKey(NonNegInt),
});

export type FeedbackUnavailableBody = typeof FeedbackUnavailableBody.Type;

/** JSON error bodies returned by `POST /api/feedback/v1` (aligned with site `ApiErrorBody`). */
export const FeedbackErrorBody = Schema.Union([
  FeedbackRateLimitedBody,
  FeedbackTooLongBody,
  FeedbackBadProofBody,
  FeedbackInvalidBody,
  FeedbackUnavailableBody,
]);

export type FeedbackErrorBody = typeof FeedbackErrorBody.Type;

/** Wire JSON response of `POST /api/feedback/v1`: accepted ID or typed error body. */
export const FeedbackWireResponse = Schema.Union([FeedbackAccepted, FeedbackErrorBody]);

export type FeedbackWireResponse = typeof FeedbackWireResponse.Type;

/** Typed Effect error when the sender exceeds the per-IP (5/h) or per-Account (20/h) budget. */
export class FeedbackRateLimitedError extends Schema.TaggedError<FeedbackRateLimitedError>()(
  "FeedbackRateLimitedError",
  {
    retryAfterSeconds: NonNegInt,
    message: Schema.String,
  }
) {}

/** Typed Effect error when Feedback text exceeds `FEEDBACK_TEXT_MAX_LENGTH` or body size cap. */
export class FeedbackTooLongError extends Schema.TaggedError<FeedbackTooLongError>()(
  "FeedbackTooLongError",
  {
    maxLength: NonNegInt,
    actualLength: Schema.optionalKey(NonNegInt),
    message: Schema.String,
  }
) {}

/** Typed Effect error when the SHA3-256 proof-of-work stamp is missing, stale or fails verification. */
export class FeedbackBadProofError extends Schema.TaggedError<FeedbackBadProofError>()(
  "FeedbackBadProofError",
  {
    requiredDifficultyBits: Schema.optionalKey(RegistrationDifficulty),
    message: Schema.String,
  }
) {}

/** Typed Effect error when the Feedback request fails schema or Account statement validation. */
export class FeedbackInvalidError extends Schema.TaggedError<FeedbackInvalidError>()(
  "FeedbackInvalidError",
  {
    message: Schema.String,
    field: Schema.optionalKey(Schema.String),
  }
) {}

/** Typed Effect error when `polaris.lux.dev` cannot be reached or returns 5xx. */
export class FeedbackUnavailableError extends Schema.TaggedError<FeedbackUnavailableError>()(
  "FeedbackUnavailableError",
  {
    message: Schema.String,
    retryAfterSeconds: Schema.optionalKey(NonNegInt),
  }
) {}

export const FeedbackError = Schema.Union([
  FeedbackRateLimitedError,
  FeedbackTooLongError,
  FeedbackBadProofError,
  FeedbackInvalidError,
  FeedbackUnavailableError,
]);

export type FeedbackError = typeof FeedbackError.Type;

/** Discriminated domain response: either an accepted Feedback ID or a typed `FeedbackError`. */
export const FeedbackResponse = Schema.Union([FeedbackAccepted, FeedbackError]);

export type FeedbackResponse = typeof FeedbackResponse.Type;

/** Maps a wire `FeedbackErrorBody` into its typed Effect `FeedbackError`. */
export const feedbackErrorFromBody = (body: FeedbackErrorBody): FeedbackError =>
  Match.value(body).pipe(
    Match.when(
      { code: "rate_limited" },
      (b) =>
        new FeedbackRateLimitedError({
          retryAfterSeconds: b.retryAfterSeconds,
          message: b.error,
        })
    ),
    Match.when(
      { code: "too_long" },
      (b) => new FeedbackTooLongError({ maxLength: b.maxLength, message: b.error })
    ),
    Match.when(
      { code: "bad_proof" },
      (b) =>
        new FeedbackBadProofError(
          b.requiredDifficultyBits === undefined
            ? { message: b.error }
            : { requiredDifficultyBits: b.requiredDifficultyBits, message: b.error }
        )
    ),
    Match.when(
      { code: "invalid" },
      (b) =>
        new FeedbackInvalidError(
          b.field === undefined ? { message: b.error } : { message: b.error, field: b.field }
        )
    ),
    Match.when(
      { code: "unavailable" },
      (b) =>
        new FeedbackUnavailableError(
          b.retryAfterSeconds === undefined
            ? { message: b.error }
            : { message: b.error, retryAfterSeconds: b.retryAfterSeconds }
        )
    ),
    Match.exhaustive
  );

/** Strict decoder rejecting undeclared properties (such as `installationId`) on `FeedbackRequest`. */
export const decodeFeedbackRequest = Schema.decodeUnknownSync(FeedbackRequest, {
  onExcessProperty: "error",
});

/** Strict JSON string decoder rejecting undeclared properties on `FeedbackRequest`. */
export const decodeFeedbackRequestJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(FeedbackRequest),
  { onExcessProperty: "error" }
);

/** Strict decoder for `FeedbackAccepted`. */
export const decodeFeedbackAccepted = Schema.decodeUnknownSync(FeedbackAccepted, {
  onExcessProperty: "error",
});

/** Strict decoder for `FeedbackWireResponse` (202 `{ id }` or error `{ code, error, fix, ... }`). */
export const decodeFeedbackWireResponse = Schema.decodeUnknownSync(FeedbackWireResponse, {
  onExcessProperty: "error",
});

/** Strict decoder for `DiagnosticsBundle`. */
export const decodeDiagnosticsBundle = Schema.decodeUnknownSync(DiagnosticsBundle, {
  onExcessProperty: "error",
});
