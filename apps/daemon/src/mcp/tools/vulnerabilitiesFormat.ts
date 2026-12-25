/** How the Vulnerability tools show a Workspace's records to an agent. */
import {
  checkFix,
  DISMISSAL_REASON_LABELS,
  DismissedBy,
  dismissedBy,
  EvidenceAttachment,
  type FixCheck,
  rankVulnerabilities,
  type Sweep,
  type Vulnerability,
  VulnerabilityLink,
  VulnerabilityLocation,
} from "@polaris/protocol";
import { Match, Predicate } from "effect";
import { frameInline, frameLine, frameText } from "../../constellation/delivery/framing.ts";
import type { VulnerabilityBook } from "../../store/vulnerabilities.ts";
import type { EarlierBook } from "../../vulnerabilities/earlierBooks.ts";

const capital = (word: string) => (word[0]?.toUpperCase() ?? "") + word.slice(1);

export const runner = (on: {
  readonly harness: string | null;
  readonly model: string | null;
  readonly source?: Sweep["source"];
}) => {
  if (on.source !== undefined && on.source !== null)
    return `imported from ${on.source.tool}${on.source.version === null ? "" : ` ${on.source.version}`}`;

  return `${on.harness ?? "no harness"} · ${on.model ?? "model not known"}`;
};

export const where = (location: VulnerabilityLocation) =>
  VulnerabilityLocation.match(location, {
    Code: ({ path, lines }) => {
      if (lines === null) return path;

      return lines.start === lines.end
        ? `${path}:${lines.start}`
        : `${path}:${lines.start}-${lines.end}`;
    },
    Route: ({ service, route }) => (route === null ? service : `${service} ${route}`),
  });

type Shown = Pick<
  Vulnerability,
  "id" | "severity" | "evidence" | "status" | "locations" | "title" | "preExisting"
>;

const evidenceName = (v: Pick<Vulnerability, "evidence">) =>
  Predicate.isTagged(v.evidence, "Proved") ? "Proved" : "Reasoned";

/** One quoted, indented block per untrusted note; no line of a note can start a tool row. */
const quotedBlock = (text: string): ReadonlyArray<string> =>
  frameText(text, "block")
    .split("\n")
    .map((line) => `  ${line}`);

const framedField = (label: string, value: string | null): ReadonlyArray<string> =>
  value === null ? [] : [`${label}:`, ...quotedBlock(value)];

/** `V-3 · High · Proved · Open · src/api/search.ts:10-14 · SQL injection in the search route`. */
export const oneLine = (v: Shown) =>
  [
    v.id,
    capital(v.severity),
    evidenceName(v),
    capital(v.status),
    ...(v.preExisting === true ? ["pre-existing"] : []),
    v.locations[0] === undefined ? "no location" : frameLine(where(v.locations[0])),
    frameLine(v.title),
  ].join(" · ");

const dismissalHead = (v: Vulnerability) => {
  if (v.dismissal === null) return null;

  const by = DismissedBy.$match(dismissedBy(v.dismissal), {
    User: () => "the user",
    Import: ({ imported }) => `the user's import of a ${frameLine(imported.tool)} suppression`,
    Lead: ({ lead }) =>
      `the Lead of ${lead.lead.constellationId} (${runner(lead.lead)}), not the user`,
  });

  return `Dismissed by ${by} as ${DISMISSAL_REASON_LABELS[v.dismissal.reason]}`;
};

/** The dismissal as the agent should read it on one line: who decided, with its note framed. */
export const dismissalLine = (v: Vulnerability) => {
  const head = dismissalHead(v);

  if (head === null || v.dismissal === null) return null;
  const note = v.dismissal.note === null ? "" : `: ${frameInline(v.dismissal.note)}`;

  return `${head}${note}`;
};

/** Why a Sweep that no longer finds an Open Vulnerability left it Open. */
export const stillOpen = (check: Exclude<FixCheck, "verified">) =>
  Match.value(check).pipe(
    Match.when(
      "imported",
      () => "this Sweep is an imported report, which never confirms a fix; an agent's Sweep must"
    ),
    Match.when(
      "no-fix",
      () =>
        "no fix is recorded since it was last found; whoever fixes it records it with vulnerability_record { id, fix }"
    ),
    Match.when(
      "not-later",
      () => "this Sweep started before its fix was recorded; a Sweep started after it can confirm"
    ),
    Match.when(
      "same-harness-and-model",
      () =>
        "this Sweep ran on the harness and model that made the fix; a Sweep on a different harness or model must confirm"
    ),
    Match.when(
      "unknown-model",
      () =>
        "this Sweep ran on the harness that made the fix, and their models can't be told apart (a default or an alias such as opus names no exact model); a Sweep on a different harness must confirm"
    ),
    Match.when(
      "same-chain",
      () =>
        "the session that recorded the fix started this one, was started by it, is a fork of it, or shares its subagent parent (or that can't be told on this Host); a Sweep by a session outside that chain must confirm"
    ),
    Match.exhaustive
  );

/** What happened to each Vulnerability a finished Sweep no longer finds. */
export const outcomes = (book: VulnerabilityBook, sweep: Sweep) =>
  sweep.noLongerFound.flatMap((id) => {
    const v = book.vulnerabilities.get(id);

    if (v === undefined) return [];

    if (sweep.fixed.includes(id)) return [`${id}: Fixed, confirmed by this Sweep`];

    if (v.status === "fixed") return [`${id}: already Fixed; this Sweep also no longer finds it`];
    const check = checkFix(v, sweep);

    return check === "verified"
      ? [`${id}: no longer found; this Sweep did not change its status`]
      : [`${id}: stays Open; ${stillOpen(check)}`];
  });

export const attachment = (item: EvidenceAttachment) =>
  EvidenceAttachment.match(item, {
    Test: ({ path, name }) =>
      `  test ${frameLine(path)}${name === null ? "" : ` (${frameLine(name)})`}`,
    Repro: ({ command, output }) => `  $ ${frameLine(command)}\n${quotedBlock(output).join("\n")}`,
    Transcript: ({ excerpt }) => `  transcript:\n${quotedBlock(excerpt).join("\n")}`,
  });

export const link = (item: VulnerabilityLink) =>
  VulnerabilityLink.match(item, {
    Session: ({ sessionId }) => `session ${sessionId}`,
    Commit: ({ sha }) => `commit ${sha}`,
    RiskFinding: ({ summaryId, findingId }) => `risk finding ${findingId} of ${summaryId}`,
  });

const optional = (label: string, value: string | null) =>
  value === null ? [] : [`${label}: ${value}`];

const statusRows = (v: Vulnerability): ReadonlyArray<string> => {
  const head = dismissalHead(v);

  if (head === null || v.dismissal === null) return [];

  return v.dismissal.note === null
    ? [`Status: ${head}`]
    : [`Status: ${head}:`, ...quotedBlock(v.dismissal.note)];
};

const proposalRows = (v: Vulnerability): ReadonlyArray<string> => {
  if (v.proposedDismissal === null) return [];

  return [
    `Dismissal proposed by session ${frameLine(v.proposedDismissal.sessionId)}: ${DISMISSAL_REASON_LABELS[v.proposedDismissal.reason]} (the user, or the Lead of the Constellation whose Sweep first found it, decides):`,
    ...quotedBlock(v.proposedDismissal.note),
  ];
};

/** The Lead's agreement with the pre-existing label, its note framed (ADR 0129). */
const agreementRows = (v: Vulnerability): ReadonlyArray<string> =>
  v.labelAgreement == null
    ? []
    : [
        `Pre-existing, agreed by the Lead of ${v.labelAgreement.lead.constellationId} (${runner(v.labelAgreement.lead)}): that Constellation's Loops leave it out of their count:`,
        ...quotedBlock(v.labelAgreement.note),
      ];

/** One Vulnerability in full: every untrusted note is framed as a quoted, indented block (V-359). */
export const detail = (v: Vulnerability): ReadonlyArray<string> => [
  oneLine(v),
  ...optional("Weakness", v.cwe),
  `Where: ${v.locations.map((loc) => frameLine(where(loc))).join("; ")}`,
  ...framedField("Description", v.description),
  ...framedField("Attack scenario", v.attackScenario),
  ...framedField("Suggested fix", v.suggestedFix),
  ...(Predicate.isTagged(v.evidence, "Proved")
    ? ["Evidence (Proved):", ...v.evidence.attachments.map(attachment)]
    : ["Evidence: Reasoned from the code; nothing shows it happening yet."]),
  `Found by: ${v.credits.map((c) => `${c.sweepId} (${capital(c.severity)})`).join(", ")}`,
  ...v.fixes.flatMap((fix) => [
    `Fix recorded by ${runner(fix)}${fix.commit === null ? "" : `, commit ${fix.commit}`}${fix.note === null ? "" : ":"}`,
    ...(fix.note === null ? [] : quotedBlock(fix.note)),
  ]),
  ...optional("Fixed", v.fixedBy === null ? null : `confirmed by ${v.fixedBy}`),
  ...agreementRows(v),
  ...statusRows(v),
  ...proposalRows(v),
  ...optional("Merged here", v.merged.length === 0 ? null : v.merged.join(", ")),
  ...optional("Links", v.links.length === 0 ? null : v.links.map(link).join("; ")),
];

/** Ranked one-liners, at most `limit`, saying how many were left out. */
export const listing = (
  vulnerabilities: ReadonlyArray<Vulnerability>,
  limit: number,
  bookOf: (v: Vulnerability) => string | null = () => null
) => {
  const ranked = rankVulnerabilities(vulnerabilities);
  const left = ranked.length - limit;

  return [
    ...ranked.slice(0, limit).map((v) => {
      const book = bookOf(v);

      return book === null ? oneLine(v) : `${oneLine(v)} · in ${book}`;
    }),
    ...(left > 0 ? [`… and ${left} more; narrow with status or path, or raise limit.`] : []),
  ];
};

/** `S-2 · claude · claude-opus-5-5 · the API · finished, found 3, fixed 1`. */
export const sweepLine = (sweep: Sweep) =>
  [
    sweep.id,
    runner(sweep),
    frameLine(sweep.scope),
    sweep.endedAt === null
      ? `running, found ${sweep.found.length}`
      : `finished, found ${sweep.found.length}, fixed ${sweep.fixed.length}`,
  ].join(" · ");

/** ADR 0129: this path's earlier books, when nothing says whether they are this Worktree's. */
export const earlierLines = (earlier: ReadonlyArray<EarlierBook>): ReadonlyArray<string> =>
  earlier.length === 0
    ? []
    : [
        "This Worktree's directories were made again without Polaris seeing it removed, so what was recorded here before is in another book:",
        ...earlier
          .slice(0, 5)
          .map(
            ({ handle, sweeps, open }) =>
              `${handle} · Sweeps: ${sweeps} · Open: ${open} · read it with vulnerabilities { checkout: "${handle}" }`
          ),
        ...(earlier.length > 5 ? [`… and ${earlier.length - 5} more`] : []),
      ];

const named = (label: string, items: ReadonlyArray<string>) =>
  items.length === 0 ? [] : [`${label}: ${items.join(", ")}`];

/** One Sweep in full: what it covered, found and no longer found. */
export const sweepDetail = (sweep: Sweep): ReadonlyArray<string> => [
  sweepLine(sweep),
  ...named("Found", sweep.found),
  ...named("No longer found", sweep.noLongerFound),
  ...named("Made Fixed", sweep.fixed),
  ...named("Checked clean", sweep.coverage?.clean.map(frameLine) ?? []),
  ...named("Not checked", sweep.coverage?.notChecked.map(frameLine) ?? []),
];
