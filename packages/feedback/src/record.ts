/**
 * Stored Feedback record written as JSON to R2 and read by the weekly digest and admin page
 * (ADR 0145, ENG-1674). Never stores raw Account JWTs, IP addresses or Installation IDs.
 */
import { PersonId } from "@polaris/protocol";
import { Schema } from "effect";
import { EngAreaLabel, FeedbackClassification, FeedbackIssueDraft } from "./classification.ts";
import {
  FEEDBACK_DIAGNOSTICS_RETENTION_DAYS,
  FEEDBACK_MAX_DIAGNOSTICS_BYTES,
  FEEDBACK_MAX_RECENT_CRASH_SIGNATURES,
  FEEDBACK_RETENTION_DAYS,
  FEEDBACK_SCHEMA_VERSION,
} from "./constants.ts";
import { CrashSignature } from "./crashSignature.ts";
import {
  DiagnosticsBundleId,
  FeedbackContext,
  FeedbackId,
  FeedbackText,
  IsoTimestamp,
  Sha256Hex,
} from "./schema.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Verified anonymous sender stored in R2 (zero identity fields). */
export const StoredFeedbackSenderAnonymous = Schema.Struct({
  kind: Schema.Literal("anonymous"),
});

export type StoredFeedbackSenderAnonymous = typeof StoredFeedbackSenderAnonymous.Type;

/** Verified Account snapshot stored in R2 after JWKS validation (never the raw JWT). */
export const StoredFeedbackSenderAccount = Schema.Struct({
  kind: Schema.Literal("account"),
  personId: PersonId,
  login: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
  name: Schema.NullOr(Schema.String.check(Schema.isMaxLength(200))),
  email: Schema.NullOr(Schema.String.check(Schema.isMaxLength(320))),
});

export type StoredFeedbackSenderAccount = typeof StoredFeedbackSenderAccount.Type;

export const StoredFeedbackSender = Schema.Union([
  StoredFeedbackSenderAnonymous,
  StoredFeedbackSenderAccount,
]);

export type StoredFeedbackSender = typeof StoredFeedbackSender.Type;

/** Reference to a 30-day diagnostics bundle object in R2. */
export const StoredDiagnosticsRef = Schema.Struct({
  bundleId: DiagnosticsBundleId,
  r2Key: Schema.String.check(
    Schema.isPattern(/^diagnostics\/v1\/\d{4}\/\d{2}\/\d{2}\/[0-9a-f]{32,64}\.json$/)
  ),
  sha256Hex: Sha256Hex,
  byteLength: Schema.Int.check(
    Schema.isBetween({ minimum: 1, maximum: FEEDBACK_MAX_DIAGNOSTICS_BYTES })
  ),
  expiresAt: IsoTimestamp,
  recentCrashSignatures: Schema.optionalKey(
    Schema.Array(CrashSignature).check(Schema.isMaxLength(FEEDBACK_MAX_RECENT_CRASH_SIGNATURES))
  ),
});

export type StoredDiagnosticsRef = typeof StoredDiagnosticsRef.Type;

/** Linear issue identifier (e.g. `ENG-1674`). */
export const LinearIssueIdentifier = Schema.String.check(
  Schema.isPattern(/^[A-Z]{2,10}-[1-9]\d*$/)
);

export type LinearIssueIdentifier = typeof LinearIssueIdentifier.Type;

export const DUPLICATE_MATCH_KINDS = ["crash-signature", "semantic"] as const;

export const DuplicateMatchKind = Schema.Literals(DUPLICATE_MATCH_KINDS);

export type DuplicateMatchKind = typeof DuplicateMatchKind.Type;

/** Linear issue created in ENG Triage from this Feedback (ADR 0145). */
export const FeedbackLinearLink = Schema.Struct({
  issueId: LinearIssueIdentifier,
  issueUrl: Schema.String.check(Schema.isPattern(/^https:\/\/linear\.app\/.+$/)),
  /** Canonical issue identifier when marked Duplicate of an existing issue, else null. */
  duplicateOf: Schema.NullOr(LinearIssueIdentifier),
  /** How the duplicate was found (`crash-signature` or Jev `semantic`), else null. */
  duplicateMatch: Schema.NullOr(DuplicateMatchKind),
  /** Existing ENG labels applied plus `Feedback`. */
  labels: Schema.Array(EngAreaLabel).check(Schema.isMaxLength(20)),
  filedAt: IsoTimestamp,
}).check(
  Schema.makeFilter(({ duplicateOf, duplicateMatch }) =>
    (duplicateOf === null) === (duplicateMatch === null)
      ? undefined
      : {
          path: ["duplicateMatch"],
          issue: "duplicateMatch must be set if and only if duplicateOf is set",
        }
  )
);

export type FeedbackLinearLink = typeof FeedbackLinearLink.Type;

export const FEEDBACK_RECORD_STATUSES = [
  "received",
  "classified",
  "filed",
  "dropped-spam",
  "failed",
] as const;

export const FeedbackRecordStatus = Schema.Literals(FEEDBACK_RECORD_STATUSES);

export type FeedbackRecordStatus = typeof FeedbackRecordStatus.Type;

/**
 * Canonical Feedback record written to R2 (180-day retention) and consumed by the weekly digest
 * cron and the telemetry-admin feedback page (ADR 0145).
 */
export const FeedbackRecord = Schema.Struct({
  schemaVersion: Schema.Literal(FEEDBACK_SCHEMA_VERSION),
  id: FeedbackId,
  receivedAt: IsoTimestamp,
  expiresAt: IsoTimestamp,
  status: FeedbackRecordStatus,
  text: FeedbackText,
  sender: StoredFeedbackSender,
  context: FeedbackContext,
  crashSignature: Schema.NullOr(CrashSignature),
  diagnostics: Schema.NullOr(StoredDiagnosticsRef),
  classification: Schema.NullOr(FeedbackClassification),
  issueDraft: Schema.NullOr(FeedbackIssueDraft),
  linear: Schema.NullOr(FeedbackLinearLink),
});

export type FeedbackRecord = typeof FeedbackRecord.Type;

const utcDatePath = (timestamp: IsoTimestamp): string => {
  const date = new Date(Date.parse(timestamp));
  const year = String(date.getUTCFullYear()).padStart(4, "0");
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");

  return `${year}/${month}/${day}`;
};

/** Date-partitioned R2 object key for a Feedback JSON record (180-day lifecycle prefix). */
export const feedbackRecordR2Key = (receivedAt: IsoTimestamp, id: FeedbackId): string =>
  `feedback/v1/${utcDatePath(receivedAt)}/${id}.json`;

/** Date-partitioned R2 object key for an opt-in diagnostics bundle (30-day lifecycle prefix). */
export const feedbackDiagnosticsR2Key = (
  receivedAt: IsoTimestamp,
  bundleId: DiagnosticsBundleId
): string => `diagnostics/v1/${utcDatePath(receivedAt)}/${bundleId}.json`;

/** Secondary R2 index key linking an Account's `personId` to a Feedback ID for deletion requests. */
export const feedbackAccountIndexR2Key = (personId: PersonId, id: FeedbackId): string =>
  `by-account/v1/${encodeURIComponent(personId)}/${id}.json`;

/** Computes the 180-day expiry timestamp for a Feedback record. */
export const feedbackRecordExpiresAt = (receivedAt: IsoTimestamp): IsoTimestamp =>
  new Date(Date.parse(receivedAt) + FEEDBACK_RETENTION_DAYS * DAY_MS).toISOString();

/** Computes the 30-day expiry timestamp for a diagnostics bundle. */
export const feedbackDiagnosticsExpiresAt = (receivedAt: IsoTimestamp): IsoTimestamp =>
  new Date(Date.parse(receivedAt) + FEEDBACK_DIAGNOSTICS_RETENTION_DAYS * DAY_MS).toISOString();

/** Strict decoder rejecting undeclared properties on a stored R2 `FeedbackRecord`. */
export const decodeFeedbackRecord = Schema.decodeUnknownSync(FeedbackRecord, {
  onExcessProperty: "error",
});

/** Strict JSON string decoder rejecting undeclared properties on a stored R2 `FeedbackRecord`. */
export const decodeFeedbackRecordJson = Schema.decodeUnknownSync(
  Schema.fromJsonString(FeedbackRecord),
  { onExcessProperty: "error" }
);
