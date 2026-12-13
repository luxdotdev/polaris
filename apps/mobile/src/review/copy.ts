/** Review's words on iPhone (Paper M5), kept in one place so the model tests can read them. */
import type { RiskFinding, RiskSummary, VerdictReason } from "@polaris/protocol";
import type { AcceptState } from "./model.ts";
import { ReplyView } from "./reply.ts";

const SOURCE: Readonly<Record<RiskFinding["source"], string>> = {
  rule: "Rule",
  classifier: "Classifier",
  agent: "Reviewer",
};

/** "Rule · 97%". */
export const findingMeta = (finding: RiskFinding): string =>
  `${SOURCE[finding.source]} · ${Math.round(finding.confidence * 100)}%`;

/** ENG-225's fixed reasons; "Other" needs a note, which the phone doesn't take yet. */
export const VERDICT_REASONS: ReadonlyArray<{
  readonly reason: VerdictReason;
  readonly label: string;
}> = [
  { reason: "false-positive", label: "False positive" },
  { reason: "not-important", label: "Not important" },
  { reason: "intended", label: "Intended" },
  { reason: "already-handled", label: "Already handled" },
  { reason: "wrong-severity", label: "Wrong severity" },
  { reason: "out-of-scope", label: "Out of scope" },
];

/** `withTurn` false at accessibility sizes: Accept drops the number, which the header names. */
export const acceptLabel = (state: AcceptState, turnNumber: number, withTurn = true): string => {
  switch (state.kind) {
    case "accepted":
      return `Turn ${turnNumber} accepted`;
    case "sending":
      return "Accepting…";
    case "checking":
    case "unchecked":
    case "working":
    case "ready":
    case "paused":
      return withTurn ? `Accept turn ${turnNumber}` : "Accept";
  }
};

/** Brief reason Accept is disabled, shown above the pill; null when Accept isn't waiting. */
export const acceptStatus = (state: AcceptState): string | null => {
  switch (state.kind) {
    case "checking":
      return "Reading risk summary…";
    case "unchecked":
      return "No risk summary";
    case "working":
      return "Turn still working";
    case "accepted":
    case "sending":
    case "ready":
    case "paused":
      return null;
  }
};

export interface ActionBarBanner {
  readonly text: string;
  readonly tone: "error" | "status";
}

/**
 * What shows above the pill: Send back's own failure, then another action's, then Send back in
 * flight, then why Accept is disabled.
 */
export const actionBarBanner = (
  notice: string | null,
  accept: AcceptState,
  reply: ReplyView = ReplyView.Closed({ canOpen: true })
): ActionBarBanner | null => {
  if (ReplyView.$is("Failed")(reply)) return { text: reply.message, tone: "error" };

  if (notice !== null) return { text: notice, tone: "error" };

  if (ReplyView.$is("Sending")(reply)) return { text: "Sending back…", tone: "status" };

  const status = acceptStatus(accept);

  return status === null ? null : { text: status, tone: "status" };
};

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

const ago = (iso: string, now: number): string => {
  const minutes = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));

  if (minutes < 1) return "just now";

  if (minutes < 60) return `${minutes}m ago`;

  const hours = Math.round(minutes / 60);

  return hours < 24 ? `${hours}h ago` : `${Math.round(hours / 24)}d ago`;
};

/** "3 files", or nothing while the diff isn't read: a count of 0 would say the Turn changed nothing. */
const filesRead = (files: number | null) => (files === null ? "" : ` ${plural(files, "file")}`);

/** The risk summary's caption: "Read 3 files at 9be04d · 1m ago"; `files` null until the diff loads. */
export const summaryCaption = (
  summary: RiskSummary | null,
  files: number | null,
  now: number
): string => {
  if (summary === null) return files === null ? "Reading…" : `Reading${filesRead(files)}…`;

  const head = summary.key.head.slice(0, 6);

  if (summary.status === "running") return `Reading${filesRead(files)} at ${head}…`;

  if (summary.status === "failed") return summary.note ?? "The risk summary failed";

  return `Read${filesRead(files)} at ${head} · ${ago(summary.endedAt ?? summary.startedAt, now)}`;
};

/** A diff load that broke without an error of its own (a defect). */
export const DIFF_BROKE = "Couldn't read this turn's diff";

/** A Risk Summary watch that closed before its first answer. */
export const RISK_ENDED = "The risk summary closed before it answered";

/** A Risk Summary watch that broke without an error of its own (a defect). */
export const RISK_BROKE = "Couldn't follow this Turn's risk summary";
