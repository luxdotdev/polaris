/**
 * How a scanner's words become Polaris's (ENG-1087): GitHub code scanning's Severity from
 * `security-severity`, then the tool's own severity, then the SARIF level; and a
 * suppression's justification as one of GitHub's dismissal reasons, or Mitigated.
 */
import { type DismissalReason, Severity } from "@polaris/protocol";
import { Schema } from "effect";

const isSeverity = Schema.is(Severity);

/** GitHub's bands of a CVSS-like `security-severity`: 9.0 Critical, 7.0 High, 4.0 Medium. */
export const severityOfScore = (score: number): Severity => {
  if (score >= 9) return "critical";

  if (score >= 7) return "high";

  return score >= 4 ? "medium" : "low";
};

/** SARIF's levels; `none` and anything unknown count as a note. */
export const severityOfLevel = (level: string | undefined): Severity => {
  if (level === "error") return "high";

  return level === "warning" || level === undefined ? "medium" : "low";
};

/** A tool's own word for it (`high`, `Critical`); null when it is none of the four. */
export const severityOfWord = (word: string | undefined): Severity | null => {
  const lower = (word ?? "").trim().toLowerCase();

  return isSeverity(lower) ? lower : null;
};

/** A `security-severity` within 0–10; null otherwise. */
export const scoreOf = (score: number | undefined): number | null =>
  score !== undefined && score >= 0 && score <= 10 ? score : null;

/** In the order a report states them: the first that names a reason wins. */
const REASONS: ReadonlyArray<readonly [RegExp, DismissalReason]> = [
  [/false[\s_-]*positive/i, "false-positive"],
  [/used[\s_-]*in[\s_-]*tests?|\btest(s|ing)?\b/i, "used-in-tests"],
  [/mitigat/i, "mitigated"],
  [/won'?t[\s_-]*fix|wontfix|accept(ed)?[\s_-]*risk/i, "wont-fix"],
];

/** GitHub's reason a justification names; Won't fix when it names none. */
export const dismissalReasonOf = (justification: string | null): DismissalReason =>
  REASONS.find(([pattern]) => pattern.test(justification ?? ""))?.[1] ?? "wont-fix";
