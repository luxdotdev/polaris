/** The view each Vulnerability tool puts in its result's `_meta` for Clients (ADR 0123). */
import {
  checkFix,
  type ConstellationRejected,
  DISMISSAL_REASON_LABELS,
  EvidenceAttachment,
  standingFixes,
  type Sweep,
  SweepOutcome,
  type Vulnerability,
  type VulnerabilityId,
  VIEW_MAX_ENTRIES,
  VIEW_MAX_TEXT,
  VULNERABILITY_VIEW_META,
  VulnerabilityToolView,
} from "@polaris/protocol";
import { Predicate, Schema } from "effect";
import type { McpToolResult } from "./shared.ts";
import { originField, type VulnerabilityBook } from "../../store/vulnerabilities.ts";
import { link, runner, stillOpen, where } from "./vulnerabilitiesFormat.ts";

/** Text cut to the view's bound, ending "…" when cut. */
export const clipped = (text: string) =>
  text.length <= VIEW_MAX_TEXT ? text : `${text.slice(0, VIEW_MAX_TEXT - 1)}…`;

const clippedOrNull = (text: string | null) => (text === null ? null : clipped(text));

/** Room kept at the end of a joined field for its "… and N more" line. */
const TAIL = 40;

/** As many of `items` as fit the view's bounds, one a line, the last one cut if it must be. */
const fitted = (items: ReadonlyArray<string>) => {
  const kept: Array<string> = [];
  let room = VIEW_MAX_TEXT - TAIL;

  for (const item of items.slice(0, VIEW_MAX_ENTRIES)) {
    const line = item.length <= room ? item : `${item.slice(0, Math.max(room - 1, 0))}…`;

    kept.push(line);
    room -= line.length + 1;

    if (line !== item || room <= 0) break;
  }

  return kept;
};

/** The first entries a view's list holds. */
export const firstEntries = <A>(items: ReadonlyArray<A>, limit = VIEW_MAX_ENTRIES) =>
  items.slice(0, Math.min(limit, VIEW_MAX_ENTRIES));

export const rowView = (v: Vulnerability) => ({
  id: v.id,
  title: clipped(v.title),
  severity: v.severity,
  evidence: Predicate.isTagged(v.evidence, "Proved") ? ("proved" as const) : ("reasoned" as const),
  status: v.status,
  ...originField(v.preExisting),
  where: v.locations[0] === undefined ? null : clipped(where(v.locations[0])),
});

export const sweepView = (sweep: Sweep) => ({
  id: sweep.id,
  scope: clipped(sweep.scope),
  harness: clippedOrNull(sweep.harness),
  model: clippedOrNull(sweep.model),
  finished: sweep.endedAt !== null,
  found: sweep.found.length,
  noLongerFound: sweep.noLongerFound.length,
  fixed: sweep.fixed.length,
});

const field = (label: string, text: string | null) =>
  text === null ? [] : [{ label, text: clipped(text) }];

const proof = (item: EvidenceAttachment) =>
  EvidenceAttachment.match(item, {
    Test: ({ path, name }) => (name === null ? path : `${path} (${name})`),
    Repro: ({ command, output }) => `$ ${command}\n${output}`,
    Transcript: ({ excerpt }) => excerpt,
  });

const joined = (label: string, items: ReadonlyArray<string>) => {
  if (items.length === 0) return [];
  const kept = fitted(items);
  const more = items.length - kept.length;

  return field(label, [...kept, ...(more === 0 ? [] : [`… and ${more} more`])].join("\n"));
};

/** One record in full, part by part: what `vulnerabilities { id }` says in its text. */
export const detailFields = (v: Vulnerability) => [
  ...field("Weakness", v.cwe),
  ...joined("Where", v.locations.map(where)),
  ...field("Description", v.description),
  ...field("Attack scenario", v.attackScenario),
  ...field("Suggested fix", v.suggestedFix),
  ...(Predicate.isTagged(v.evidence, "Proved")
    ? joined("Proof", v.evidence.attachments.map(proof))
    : []),
  ...joined(
    "Found by",
    v.credits.map((c) => `${c.sweepId} (${c.severity})`)
  ),
  ...joined(
    "Fixes",
    v.fixes.map((fix) =>
      [runner(fix), fix.commit, fix.note].filter((part) => part !== null).join(" · ")
    )
  ),
  ...field("Confirmed fixed by", v.fixedBy),
  ...field("Lead agrees it is pre-existing", v.labelAgreement?.note ?? null),
  ...field(
    "Dismissed as",
    v.dismissal === null
      ? null
      : [DISMISSAL_REASON_LABELS[v.dismissal.reason], v.dismissal.note]
          .filter((part) => part !== null)
          .join(": ")
  ),
  ...field(
    "Dismissal proposed",
    v.proposedDismissal === null
      ? null
      : `${DISMISSAL_REASON_LABELS[v.proposedDismissal.reason]}: ${v.proposedDismissal.note}`
  ),
  ...joined("Merged here", v.merged),
  ...joined("Links", v.links.map(link)),
];

/** One Sweep in full: what `vulnerabilities { sweep }` says in its text. */
export const sweepFields = (sweep: Sweep) => [
  ...joined("Found", sweep.found),
  ...joined("No longer found", sweep.noLongerFound),
  ...joined("Made fixed", sweep.fixed),
  ...joined("Checked", sweep.coverage?.clean ?? []),
  ...joined("Not checked", sweep.coverage?.notChecked ?? []),
];

const encode = Schema.encodeSync(VulnerabilityToolView);

/** The text result with the view beside it; the agent reads only the text. */
export const withView = (result: McpToolResult, view: VulnerabilityToolView): McpToolResult => ({
  ...result,
  _meta: { [VULNERABILITY_VIEW_META]: encode(view) },
});

/** The view of a refusal: the findings the agent read, bounded. */
export const refusedView = (error: ConstellationRejected) =>
  VulnerabilityToolView.cases.Refused.make({
    findings: firstEntries(error.findings).map((finding) => ({
      code: clipped(finding.code),
      message: clipped(finding.message),
      fix: clipped(finding.fix),
    })),
  });

/** What a finished Sweep came to for each record it named: the structured form of its text. */
const allOutcomes = (
  book: VulnerabilityBook,
  sweep: Sweep,
  untouched: ReadonlyArray<VulnerabilityId>
): ReadonlyArray<typeof SweepOutcome.Type> => [
  ...sweep.noLongerFound.flatMap((id): ReadonlyArray<typeof SweepOutcome.Type> => {
    const v = book.vulnerabilities.get(id);

    if (v === undefined) return [];

    if (sweep.fixed.includes(id)) return [{ id, outcome: "fixed" as const, reason: null }];

    if (v.status === "fixed") return [{ id, outcome: "not-open" as const, reason: null }];
    const check = checkFix(v, sweep);

    return [
      {
        id,
        outcome: "stays-open" as const,
        reason: clipped(
          check === "verified" ? "this Sweep did not change its status" : stillOpen(check)
        ),
      },
    ];
  }),
  ...untouched.map((id) => ({ id, outcome: "not-open" as const, reason: null })),
];

/** The first outcomes a view holds, and how many there were. */
export const outcomeViews = (
  book: VulnerabilityBook,
  sweep: Sweep,
  untouched: ReadonlyArray<VulnerabilityId>
) => {
  const all = allOutcomes(book, sweep, untouched);

  return { outcomes: firstEntries(all), outcomesTotal: all.length };
};

/** How a record stands for the agent that just recorded it. */
export const standingOf = (v: Vulnerability, isNew: boolean) => {
  if (v.status === "dismissed") return "stays-dismissed" as const;

  if (v.status === "fixed") return "stays-fixed" as const;

  if (v.fixes.length > 0 && standingFixes(v).length === 0) return "fix-did-not-hold" as const;

  return isNew ? ("new" as const) : ("found-again" as const);
};
