/**
 * How the view names records (Paper V1–V5; CONTEXT.md, Vulnerability and Sweep): `S2` for a
 * Sweep, "claude · opus" for what ran it, `path:line` for a location, and the credit lines.
 */
import {
  DISMISSAL_REASON_LABELS,
  type Dismissal,
  dismissedBy,
  DismissedBy,
  type Severity,
  type Sweep,
  type SweepCredit,
  type SweepId,
  type Vulnerability,
  type VulnerabilityLocation,
  type VulnerabilityStatus,
} from "@polaris/protocol";
import { SEVERITY_LABELS } from "@polaris/ui";
import { Match } from "effect";

/** `S2` of `S-2`, as the mock writes a Sweep everywhere. */
export const sweepLabel = (id: SweepId | string) => `S${id.slice(2)}`;

/** "claude · opus": the Harness and the Model a session ran on; either may be unknown. */
export const runnerLabel = (harness: string | null, model: string | null) =>
  [harness ?? "imported", model ?? "default model"].join(" · ");

const linesLabel = (lines: { readonly start: number; readonly end: number } | null) => {
  if (lines === null) return "";

  return lines.end === lines.start ? `:${lines.start}` : `:${lines.start}-${lines.end}`;
};

export const locationLabel = (location: VulnerabilityLocation): string =>
  Match.valueTags(location, {
    Code: ({ path, lines }) => `${path}${linesLabel(lines)}`,
    Route: ({ service, route }) => (route === null ? service : `${service} ${route}`),
  });

/** "S2 + S5": the Sweeps credited, oldest first. */
export const creditsLabel = (credits: ReadonlyArray<SweepCredit>) =>
  credits.map((c) => sweepLabel(c.sweepId)).join(" + ");

const STATUS_TITLES: Readonly<Record<VulnerabilityStatus, string>> = {
  open: "Open vulnerabilities",
  fixed: "Fixed vulnerabilities",
  dismissed: "Dismissed vulnerabilities",
};

const STATUS_NOTES: Readonly<Record<VulnerabilityStatus, string>> = {
  open: "ranked by severity, then evidence",
  fixed: "confirmed by a later sweep",
  dismissed: "reopen any at any time",
};

/** The panel header: its title, then the count and how the list reads. */
export const listHeading = (status: VulnerabilityStatus | null, count: number) => ({
  title: status === null ? "Vulnerabilities" : STATUS_TITLES[status],
  note: `${count} · ${status === null ? "ranked by severity, then evidence" : STATUS_NOTES[status]}`,
});

/** A row's second line after the location and evidence: who found it, or how it ended. */
export const rowStatus = (v: Vulnerability): string => {
  if (v.status === "fixed" && v.fixedBy !== null)
    return `fixed, confirmed by ${sweepLabel(v.fixedBy)}`;

  if (v.status === "dismissed" && v.dismissal !== null)
    return `dismissed as ${DISMISSAL_REASON_LABELS[v.dismissal.reason]}`;

  return creditsLabel(v.credits);
};

/** Who found it, under a "Found by" label: "One sweep", "Both sweeps · 2 models", "3 sweeps · 1 model". */
export const foundBy = (credits: ReadonlyArray<SweepCredit>, sweeps: ReadonlyArray<Sweep>) => {
  const runners = new Set(
    credits.flatMap((c) => {
      const sweep = sweeps.find((s) => s.id === c.sweepId);

      return sweep === undefined ? [] : [runnerLabel(sweep.harness, sweep.model)];
    })
  );

  if (credits.length <= 1) return "One sweep";
  const models = `${runners.size} ${runners.size === 1 ? "model" : "models"}`;

  return credits.length === 2 ? `Both sweeps · ${models}` : `${credits.length} sweeps · ${models}`;
};

const lower = (severity: Severity) => SEVERITY_LABELS[severity];

/**
 * The sweeps' disagreement in words, or null when they agree: each one's Severity, and that the
 * record shows the highest (rule: keep every Sweep's Severity, rank by the highest).
 */
export const disagreement = (v: Vulnerability): string | null => {
  const given = new Set(v.credits.map((c) => c.severity));

  if (given.size <= 1) return null;
  const each = v.credits.map((c) => `${sweepLabel(c.sweepId)} rated it ${lower(c.severity)}`);

  return `The sweeps disagree: ${each.join(", ")}. It shows the highest, ${lower(v.severity)}.`;
};

/** "by you", "by an import", "by the lead": who a record reads as dismissed by (ADR 0146). */
export const dismisserOf = (dismissal: Dismissal): string =>
  DismissedBy.$match(dismissedBy(dismissal), {
    Lead: () => "by the lead",
    Import: () => "by an import",
    User: () => "by you",
  });

/** A selected book or Loop that holds nothing (ADR 0146); the Workspace may hold records elsewhere. */
export const emptyBookCopy = (scope: "workspace" | "worktree" | "removed" | "loop") =>
  Match.value(scope).pipe(
    Match.when("workspace", () => ({
      title: "Nothing recorded in the workspace directory",
      fact: "Sweeps run in worktrees file what they find there. All checkouts lists every book.",
    })),
    Match.when("worktree", () => ({
      title: "Nothing recorded in this worktree",
      fact: "A sweep run in this worktree files what it finds here.",
    })),
    Match.when("removed", () => ({
      title: "Nothing left in this removed worktree",
      fact: "Its records were merged into others. Nothing more can be filed here.",
    })),
    Match.when("loop", () => ({
      title: "This loop hasn’t recorded anything yet",
      fact: "Its sweeps file what they find here once each round settles.",
    })),
    Match.exhaustive
  );
