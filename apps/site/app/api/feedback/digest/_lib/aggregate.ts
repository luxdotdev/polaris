import {
  isIssueFilingKind,
  type FeedbackId,
  type FeedbackIssueKind,
  type FeedbackRecord,
  type LinearIssueIdentifier,
} from "@polaris/feedback";
import { site } from "../../../../../components/links";

export type DigestQuotedItem = {
  readonly id: FeedbackId;
  readonly kind: "Praise" | "Other";
  readonly text: string;
  readonly version: string;
  readonly channel: "stable" | "nightly";
  readonly senderLabel: string;
  readonly receivedAt: string;
  readonly adminUrl: string;
};

export type DigestIssueRow = {
  readonly issueId: LinearIssueIdentifier;
  readonly issueUrl: string;
  readonly title: string;
  readonly kind: FeedbackIssueKind;
  readonly reportCount: number;
  readonly duplicateCount: number;
  readonly filedThisWeek: boolean;
};

export type DigestCounts = {
  readonly feedback: number;
  readonly issuesFiled: number;
  readonly duplicates: number;
  readonly praiseAndOther: number;
};

export type WeeklyDigestData = {
  readonly weekStartIso: string;
  readonly weekEndIso: string;
  readonly weekOfLabel: string;
  readonly counts: DigestCounts;
  readonly praiseAndOther: readonly DigestQuotedItem[];
  readonly issues: readonly DigestIssueRow[];
  readonly adminUrl: string;
};

const WEEK_OF_FORMATTER = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  month: "short",
  day: "numeric",
  year: "numeric",
});

export function feedbackAdminUrl(id: FeedbackId): string {
  return `${site.origin}/telemetry/feedback/${encodeURIComponent(id)}`;
}

export const FEEDBACK_ADMIN_URL = `${site.origin}/telemetry`;

function formatSender(sender: FeedbackRecord["sender"]): string {
  return sender.kind === "account" ? `@${sender.login}` : "anonymous";
}

function fallbackTitle(text: string): string {
  const firstLine = text.trim().split(/\r?\n/)[0]?.replaceAll(/\s+/g, " ").trim() ?? "";

  return firstLine.length > 120 ? `${firstLine.slice(0, 117)}…` : firstLine;
}

function canonicalIssueUrl(
  issueUrl: string,
  filedId: LinearIssueIdentifier,
  canonicalId: LinearIssueIdentifier
): string {
  if (filedId === canonicalId) return issueUrl;
  const segment = `/issue/${filedId}`;
  const index = issueUrl.indexOf(segment);

  if (index === -1) return issueUrl;

  return `${issueUrl.slice(0, index)}/issue/${canonicalId}`;
}

type MutableIssueRow = {
  issueId: LinearIssueIdentifier;
  issueUrl: string;
  title: string;
  kind: FeedbackIssueKind;
  reportCount: number;
  duplicateCount: number;
  filedThisWeek: boolean;
};

function mergeLinearRecord(
  issuesById: Map<LinearIssueIdentifier, MutableIssueRow>,
  record: FeedbackRecord,
  kind: FeedbackIssueKind
) {
  const { linear } = record;

  if (!linear) return { filed: 0, duplicate: 0 };
  const isDuplicate = linear.duplicateOf !== null;
  const canonicalId = linear.duplicateOf ?? linear.issueId;
  const title = record.issueDraft?.title ?? fallbackTitle(record.text);
  const url = canonicalIssueUrl(linear.issueUrl, linear.issueId, canonicalId);
  const existing = issuesById.get(canonicalId);

  if (!existing) {
    issuesById.set(canonicalId, {
      issueId: canonicalId,
      issueUrl: url,
      title,
      kind,
      reportCount: 1,
      duplicateCount: isDuplicate ? 1 : 0,
      filedThisWeek: !isDuplicate,
    });
  } else {
    existing.reportCount += 1;

    if (isDuplicate) existing.duplicateCount += 1;
    else {
      existing.filedThisWeek = true;
      existing.issueUrl = url;
      existing.title = title;
      existing.kind = kind;
    }
  }

  return isDuplicate ? { filed: 0, duplicate: 1 } : { filed: 1, duplicate: 0 };
}

function compareQuoted(a: DigestQuotedItem, b: DigestQuotedItem): number {
  if (a.kind !== b.kind) return a.kind === "Praise" ? -1 : 1;

  if (a.receivedAt !== b.receivedAt) return b.receivedAt.localeCompare(a.receivedAt);

  return a.id.localeCompare(b.id);
}

function compareIssues(a: DigestIssueRow, b: DigestIssueRow): number {
  if (a.reportCount !== b.reportCount) return b.reportCount - a.reportCount;

  if (a.filedThisWeek !== b.filedThisWeek) return a.filedThisWeek ? -1 : 1;

  return a.issueId.localeCompare(b.issueId);
}

/** Aggregates a week's stored Feedback records into the digest counts, quotes, and issue table. */
export function aggregateWeeklyDigest(
  records: readonly FeedbackRecord[],
  windowStartMs: number,
  windowEndMs: number
): WeeklyDigestData {
  const praiseAndOther: DigestQuotedItem[] = [];
  const issuesById = new Map<LinearIssueIdentifier, MutableIssueRow>();
  let issuesFiled = 0;
  let duplicates = 0;

  for (const record of records) {
    const { classification } = record;

    if (record.status === "dropped-spam" || !classification || classification.spam) continue;

    if (record.linear) {
      const kind: FeedbackIssueKind = isIssueFilingKind(classification.kind)
        ? classification.kind
        : "Bug";

      const delta = mergeLinearRecord(issuesById, record, kind);

      issuesFiled += delta.filed;
      duplicates += delta.duplicate;
      continue;
    }

    if (classification.kind === "Praise" || classification.kind === "Other") {
      praiseAndOther.push({
        id: record.id,
        kind: classification.kind,
        text: record.text,
        version: record.context.appVersion,
        channel: record.context.channel,
        senderLabel: formatSender(record.sender),
        receivedAt: record.receivedAt,
        adminUrl: feedbackAdminUrl(record.id),
      });
    }
  }

  praiseAndOther.sort(compareQuoted);
  const issues = [...issuesById.values()].sort(compareIssues);

  return {
    weekStartIso: new Date(windowStartMs).toISOString(),
    weekEndIso: new Date(windowEndMs).toISOString(),
    weekOfLabel: WEEK_OF_FORMATTER.format(new Date(windowStartMs)),
    counts: {
      feedback: issuesFiled + duplicates + praiseAndOther.length,
      issuesFiled,
      duplicates,
      praiseAndOther: praiseAndOther.length,
    },
    praiseAndOther,
    issues,
    adminUrl: FEEDBACK_ADMIN_URL,
  };
}

export function isEmptyDigest(digest: WeeklyDigestData): boolean {
  return digest.counts.feedback === 0;
}
