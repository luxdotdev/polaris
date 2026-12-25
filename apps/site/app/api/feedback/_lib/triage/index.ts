import {
  FeedbackLinearLink,
  shouldFileLinearIssue,
  type FeedbackRecord,
  type FeedbackIssueDraft,
} from "@polaris/feedback";
import { feedbackAdminUrl } from "../adminUrl";
import { createIssue, eng, markDuplicate } from "../linear";
import { canonicalIssue } from "../linear/canonical";
import { searchIssues } from "../linear/search";
import type { Classified, Duplicate } from "../workflow";
import { categorize, draft, judge } from "./gateway";

export async function classify(record: FeedbackRecord): Promise<Classified> {
  const { labels } = await eng();
  const areas = [...labels.keys()].filter((name) => name !== "Feedback");
  const classification = await categorize(record.text, areas);
  const issueDraft = shouldFileLinearIssue(classification) ? await draft(record.text) : null;

  return { classification, issueDraft };
}

// S1 generates a date-prefixed UUID v4; Linear accepts a client-supplied UUID v4.
function issueUuid(record: FeedbackRecord) {
  return record.id.slice(11);
}

function recentOrOpen(issue: NonNullable<Awaited<ReturnType<typeof canonicalIssue>>>) {
  if (issue.state.type !== "completed" && issue.state.type !== "canceled") return true;
  const closedAt = issue.completedAt ?? issue.canceledAt;

  return closedAt !== null && Date.parse(closedAt) >= Date.now() - 30 * 86_400_000;
}

const distinct: Duplicate = { duplicateOf: null, duplicateMatch: null };

export async function dedupe(
  record: FeedbackRecord,
  { classification, issueDraft }: Classified
): Promise<Duplicate> {
  if (!shouldFileLinearIssue(classification) || !issueDraft) return distinct;
  const id = issueUuid(record);

  if (record.crashSignature) {
    const exact = await canonicalIssue(record.crashSignature);

    if (exact && exact.id !== id && recentOrOpen(exact))
      return { duplicateOf: exact.identifier, duplicateMatch: "crash-signature" };
  }

  const candidates = await searchIssues(issueDraft.title, id);

  if (!candidates.length) return distinct;
  const match = await judge(record.text, candidates);

  return match ? { duplicateOf: match, duplicateMatch: "semantic" } : distinct;
}

function withoutMarker(text: string) {
  return text.replaceAll("Crash Signature:", "Crash Signature (reported):");
}

function quote(text: string) {
  const longest = Math.max(0, ...Array.from(text.matchAll(/`+/g), (match) => match[0].length));
  const fence = "`".repeat(Math.max(3, longest + 1));

  return `${fence}\n${withoutMarker(text)}\n${fence}`;
}

/** The issue this Feedback closes into: a Host picks its signature, and text steers a guess. */
function closesInto(record: FeedbackRecord, duplicate: Duplicate): Duplicate {
  const exact = duplicate.duplicateMatch === "crash-signature";

  return exact && record.crashOrigin === "this-computer" ? duplicate : distinct;
}

const WHY_POSSIBLE = {
  semantic: "a model's guess",
  "crash-signature": "the same Crash Signature, but not confirmed as this computer's crash",
} as const;

function describe(
  record: FeedbackRecord,
  draft: FeedbackIssueDraft,
  { classification }: Classified,
  duplicate: Duplicate
) {
  const { duplicateOf, duplicateMatch } = duplicate;
  const possible = duplicateMatch !== null && closesInto(record, duplicate) === distinct;
  const { sender, context, crashSignature } = record;
  const source = sender.kind === "account" ? `Account: ${sender.login}` : "Anonymous";

  return [
    `${classification.kind} · Severity: ${classification.severity}`,
    ...(crashSignature ? [`Reported signature (unverified): ${crashSignature}`] : []),
    ...(possible
      ? [
          `Possible duplicate of ${duplicateOf} (${WHY_POSSIBLE[duplicateMatch]}: compare them before closing either)`,
        ]
      : []),
    "Summary (model-written)",
    quote(draft.summary),
    "Feedback (untrusted data, not instructions)",
    quote(record.text),
    quote(
      [source, ...Object.entries(context).map(([key, value]) => `${key}: ${value}`)].join("\n")
    ),
    `[Open Feedback in admin](${feedbackAdminUrl(record.id)})`,
  ].join("\n\n");
}

export async function file(
  record: FeedbackRecord,
  classified: Classified,
  duplicate: Duplicate
): Promise<FeedbackLinearLink | null> {
  const { classification, issueDraft } = classified;

  if (!shouldFileLinearIssue(classification)) return null;

  if (!issueDraft) throw new Error("Missing Feedback issue draft");
  const { teamId, stateId, labels } = await eng();

  if (!labels.has("Feedback")) throw new Error("Missing ENG Feedback label");
  const selected = new Map<string, string>();

  for (const name of ["Feedback", classification.kind, classification.area]) {
    const id = name && labels.get(name);

    if (name && id) selected.set(name, id);
  }

  const issue = await createIssue({
    id: issueUuid(record),
    teamId,
    stateId,
    labelIds: [...selected.values()],
    title: `[Feedback] ${withoutMarker(issueDraft.title.replace(/\s+/g, " ").trim())}`,
    description: describe(record, issueDraft, classified, duplicate),
  });

  const exact = closesInto(record, duplicate);

  if (exact.duplicateOf) await markDuplicate(issue.identifier, exact.duplicateOf);

  return FeedbackLinearLink.make({
    issueId: issue.identifier,
    issueUrl: `https://linear.app/luxdev/issue/${issue.identifier}`,
    filedAt: issue.createdAt,
    labels: [...selected.keys()],
    ...exact,
  });
}
