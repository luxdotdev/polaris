/**
 * Feedback classification schemas used by the server workflow (ADR 0150, ENG-1674):
 * Jev classifies kind, severity, spam and area (an existing ENG Linear label name);
 * Muse Ember drafts the Linear issue title and summary.
 */
import { Severity } from "@polaris/protocol";
import { Schema } from "effect";

export const FEEDBACK_KINDS = [
  "Bug",
  "Crash",
  "Request",
  "UX",
  "Performance",
  "Praise",
  "Other",
] as const;

export const FeedbackKind = Schema.Literals(FEEDBACK_KINDS);

export type FeedbackKind = typeof FeedbackKind.Type;

/** Feedback kinds that file a Linear issue in ENG Triage (ADR 0150). */
export const FEEDBACK_ISSUE_KINDS = ["Bug", "Crash", "Request", "UX", "Performance"] as const;

export const FeedbackIssueKind = Schema.Literals(FEEDBACK_ISSUE_KINDS);

export type FeedbackIssueKind = typeof FeedbackIssueKind.Type;

/** Feedback kinds included in the weekly digest without filing a Linear issue (ADR 0150). */
export const FEEDBACK_DIGEST_ONLY_KINDS = ["Praise", "Other"] as const;

const ISSUE_KIND_SET = new Set<FeedbackKind>(FEEDBACK_ISSUE_KINDS);

/** Severity taxonomy shared with Polaris Review and Vulnerabilities (`critical | high | medium | low`). */
export const FeedbackSeverity = Severity;

export type FeedbackSeverity = Severity;

/** Name of an existing ENG team label in Linear (non-empty, trimmed, no control chars). */
export const EngAreaLabel = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(100),
  Schema.makeFilter(
    (value) => value.trim() === value && value.length > 0 && !/[\r\n\t\0]/.test(value)
  )
);

export type EngAreaLabel = typeof EngAreaLabel.Type;

/** Structured classification emitted by Jev for a single Feedback submission. */
export const FeedbackClassification = Schema.Struct({
  kind: FeedbackKind,
  severity: FeedbackSeverity,
  spam: Schema.Boolean,
  /** Existing ENG Linear label name, or null when no specific area applies. */
  area: Schema.NullOr(EngAreaLabel),
  /** Optional 0..1 classifier confidence when reported by Jev. */
  confidence: Schema.optionalKey(Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 }))),
});

export type FeedbackClassification = typeof FeedbackClassification.Type;

/** Issue title and summary drafted by Muse Ember for issue-filing Feedback (ADR 0150). */
export const FeedbackIssueDraft = Schema.Struct({
  title: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(200),
    Schema.makeFilter((value) => value.trim().length > 0)
  ),
  summary: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(4_000),
    Schema.makeFilter((value) => value.trim().length > 0)
  ),
});

export type FeedbackIssueDraft = typeof FeedbackIssueDraft.Type;

/** Whether `kind` routes to Linear ENG Triage (Bugs, Crashes, Requests, UX, Performance). */
export const isIssueFilingKind = (kind: FeedbackKind): kind is FeedbackIssueKind =>
  ISSUE_KIND_SET.has(kind);

/** Whether a classified Feedback submission files a Linear issue (non-spam and issue-filing kind). */
export const shouldFileLinearIssue = (classification: FeedbackClassification): boolean =>
  !classification.spam && isIssueFilingKind(classification.kind);

/** Strict decoder rejecting undeclared fields on a Jev classification payload. */
export const decodeFeedbackClassification = Schema.decodeUnknownSync(FeedbackClassification, {
  onExcessProperty: "error",
});
