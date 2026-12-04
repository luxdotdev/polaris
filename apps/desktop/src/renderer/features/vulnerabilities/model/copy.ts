/**
 * How the view names records (Paper V1–V5; CONTEXT.md, Vulnerability and Sweep): `S2` for a
 * Sweep, "claude · opus" for what ran it, `path:line` for a location, and the credit lines.
 */
import {
  DISMISSAL_REASON_LABELS,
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
  fixed: "each confirmed by a later sweep on another harness or model than its fix",
  dismissed: "only you dismiss, and you can reopen any",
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

/** "Found by both", "Found by one sweep", "Found by 3 sweeps", with how many models. */
export const foundByHeading = (
  credits: ReadonlyArray<SweepCredit>,
  sweeps: ReadonlyArray<Sweep>
) => {
  const runners = new Set(
    credits.flatMap((c) => {
      const sweep = sweeps.find((s) => s.id === c.sweepId);

      return sweep === undefined ? [] : [runnerLabel(sweep.harness, sweep.model)];
    })
  );

  if (credits.length <= 1) return "Found by one sweep";
  const models = `${runners.size} ${runners.size === 1 ? "model" : "models"}`;

  return credits.length === 2
    ? `Found by both · 2 sweeps, ${models}`
    : `Found by ${credits.length} sweeps · ${models}`;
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
