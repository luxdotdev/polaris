/** A Loop in words (DESIGN.md, Constellation → Loops): its condition, readings and status. */
import {
  type ConstellationId,
  DISMISSAL_REASON_LABELS,
  ExitCondition,
  type LeadDismissedEntry,
  leftOutOf,
  type Loop,
  LoopReading,
  type LoopRound,
  type VulnerabilityStatus,
  type NotificationItem,
  SEVERITY_RANK,
  severityCounts,
  type SeverityTally,
} from "@polaris/protocol";
import { Match } from "effect";
import type { ConstellationRecord } from "../../store/constellation.ts";
import { frameInline } from "../delivery/framing.ts";
import {
  constellationName,
  PRIVATE_WORKER_TEXT,
  projectLoop,
  type WorkerText,
} from "../statusPrivacy.ts";
import type { LoopEvent } from "./fold.ts";
import { loopOf } from "./model.ts";

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

const title = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

/** Withheld text is Polaris's own words and stays unquoted (ENG-1293). */
const shown = (text: string) => (text === PRIVATE_WORKER_TEXT ? text : frameInline(text));

/** The exit condition in words, with the Command quoted. */
export const conditionText = (until: ExitCondition) =>
  ExitCondition.match(until, {
    Command: ({ command }) =>
      command === PRIVATE_WORKER_TEXT
        ? "until its command passes"
        : `until ${frameInline(command)} passes`,
    Count: ({ of, atMost }) =>
      atMost === 0
        ? `until no open vulnerability ≥ ${title(of.severity)}`
        : `until at most ${atMost} open ${atMost === 1 ? "vulnerability" : "vulnerabilities"} ≥ ${title(of.severity)}`,
    Checks: () => "until every check on the round's claims passes",
  });

/** A reading's own figure, for "was 31". */
const figure = (reading: LoopReading | null | undefined) =>
  reading == null
    ? null
    : LoopReading.match(reading, {
        Command: ({ count }) => count,
        Count: ({ count }) => count,
        Checks: ({ failed }) => failed.length,
      });

const was = (previous: LoopReading | null | undefined) => {
  const before = figure(previous);

  return before === null ? "" : ` · was ${before}`;
};

/** Counts taken at different Severities (a tightened Loop) are not set against each other. */
const sameBar = (
  breakdown: Extract<LoopReading, { _tag: "Count" }>["breakdown"],
  previous: LoopReading | null | undefined
) =>
  previous == null ||
  !LoopReading.guards.Count(previous) ||
  previous.breakdown.length === breakdown.length;

/** What the condition last read, with the Round before it: "12 errors · was 31". */
export const readingText = (reading: LoopReading, previous?: LoopReading | null) =>
  LoopReading.match(reading, {
    Command: ({ exitCode, summary }) => {
      if (exitCode === null) return `not run: ${shown(summary)}`;

      return `${summary === "" ? `exit ${exitCode}` : frameInline(summary)}${was(previous)}`;
    },
    Count: ({ count, breakdown, summary }) => {
      if (count === null)
        return `not counted: ${summary == null ? "no reading" : frameInline(summary)}`;
      const parts = breakdown.filter((b) => b.count > 0).map((b) => `${b.count} ${b.severity}`);

      return `${count} open${parts.length === 0 ? "" : ` (${parts.join(", ")})`}${sameBar(breakdown, previous) ? was(previous) : ""}`;
    },
    Checks: ({ checks, failed }) => {
      if (checks === 0) return "no checks reported";

      if (failed.length === 0) return `${plural(checks, "check")} passed`;

      return `${failed.length} of ${plural(checks, "check")} failed (${failed.map(frameInline).join(", ")})${was(previous)}`;
    },
  });

type CountReading = Extract<LoopReading, { _tag: "Count" }>;

type RemainingEntry = CountReading["remaining"][number];

/** Whether the Loop counts it at its Severity: a label nobody agreed with leaves nothing out. */
const awaitsAgreement = (
  reading: CountReading,
  { agreedBy, preExisting, severity }: RemainingEntry
) => preExisting && agreedBy === null && reading.breakdown.some((b) => b.severity === severity);

/** Why a listed record counts or doesn't (ADR 0129); older readings say only "pre-existing". */
const labelText = (reading: CountReading, entry: RemainingEntry) => {
  if (!entry.preExisting) return "";

  return Match.value(entry.agreedBy).pipe(
    Match.when(undefined, () => ", pre-existing"),
    Match.when("session", () => ", pre-existing, another session agreed: not counted"),
    Match.when("lead", () => ", pre-existing, the Lead agreed: not counted"),
    Match.when(null, () =>
      awaitsAgreement(reading, entry)
        ? ", pre-existing, nobody agreed: counted"
        : ", pre-existing, nobody agreed"
    ),
    Match.exhaustive
  );
};

/** How a counted pre-existing record leaves the count; "" when none waits on it. */
const agreementText = (reading: LoopReading | null | undefined) => {
  if (reading == null || !LoopReading.guards.Count(reading)) return "";
  const waiting = reading.remaining.filter((entry) => awaitsAgreement(reading, entry));

  return waiting.length === 0
    ? ""
    : ` ${waiting.length === 1 ? "1 counted record is" : `${waiting.length} counted records are`} labelled pre-existing with no second party's agreement (${waiting
        .slice(0, DISMISSALS_SHOWN)
        .map(({ id }) => id)
        .join(
          ", "
        )}${waiting.length > DISMISSALS_SHOWN ? ", …" : ""}): each leaves the count once another session finds it in the Round it was recorded in, or the Lead agrees with vulnerability_dismiss { id, agreePreExisting: true, note }.`;
};

const remainingText = (reading: LoopReading | null | undefined) => {
  if (reading == null || !LoopReading.guards.Count(reading) || reading.remaining.length === 0)
    return "";

  const rows = reading.remaining.map(
    (entry) => `${entry.id} (${title(entry.severity)}${labelText(reading, entry)})`
  );

  const more = (reading.remainingTotal ?? rows.length) - rows.length;

  return ` Still open: ${rows.join(", ")}${more > 0 ? ` and ${more} more` : ""}.`;
};

const reasonLabel = (reason: string) =>
  Object.entries(DISMISSAL_REASON_LABELS).find(([key]) => key === reason)?.[1] ?? reason;

/** A listed Lead dismissal; `now` is the record's status when the reader has the rows. */
export interface ListedDismissal extends LeadDismissedEntry {
  readonly now?: VulnerabilityStatus | undefined;
}

/** At most this many dismissals are listed, each note cut to `NOTE_SHOWN`: a list stays short. */
export const DISMISSALS_SHOWN = 20;

export const NOTE_SHOWN = 240;

const NOW: Readonly<Record<VulnerabilityStatus, string>> = {
  open: "Open",
  fixed: "Fixed",
  dismissed: "dismissed by the user",
};

const reopenedText = (entry: ListedDismissal) => {
  if (!entry.reopened) return "";

  return entry.now === undefined
    ? ", reopened by the user since"
    : `, reopened by the user, now ${NOW[entry.now]}`;
};

const boundedInline = (text: string, limit: number) => {
  const whole = frameInline(text);

  if (text.length <= limit && whole.length <= limit + 2) return { text: whole, cut: false };
  let low = 0;
  let high = Math.min(text.length, limit);

  while (low < high) {
    const mid = Math.ceil((low + high) / 2);

    if (frameInline(text.slice(0, mid)).length <= limit + 2) low = mid;
    else high = mid - 1;
  }

  // Avoid splitting a UTF-16 surrogate pair at the boundary.
  const end =
    low > 0 && text.charCodeAt(low - 1) >= 0xd800 && text.charCodeAt(low - 1) <= 0xdbff
      ? low - 1
      : low;

  return { text: frameInline(text.slice(0, end)), cut: true };
};

const noteText = (entry: ListedDismissal) => {
  const shown = boundedInline(entry.note, NOTE_SHOWN);

  return shown.cut
    ? `${shown.text}… (cut at ${NOTE_SHOWN} characters; vulnerabilities { id: "${entry.id}", checkout: "all" } has it whole)`
    : shown.text;
};

const DISMISSAL_HEADING = /^( *)Dismissed by the lead, not the user \(\d+\):$/;

/** Leading indentation when `line` opens a formatted Lead-dismissal block, else null. */
export const leadDismissalHeadingIndent = (line: string): string | null =>
  DISMISSAL_HEADING.exec(line)?.[1] ?? null;

/** The Host's Constellations, to name another one, and what of their text the reader may have. */
export interface LeadNames {
  readonly constellations: ReadonlyMap<ConstellationId, ConstellationRecord>;
  readonly allow?: WorkerText | undefined;
}

/** Its name, or its id where it is gone or the reader may not have the name (ENG-1640). */
export const leadConstellation = (id: ConstellationId, names?: LeadNames) => {
  const record = names?.constellations.get(id);

  return record === undefined ? `Constellation ${id}` : constellationName(record, names?.allow);
};

/** V-412: another Constellation's Lead made it, so the row names that Constellation. */
const byText = (entry: ListedDismissal, names?: LeadNames) =>
  entry.by === undefined
    ? ""
    : `, by the lead of ${frameInline(leadConstellation(entry.by, names))}`;

const dismissedRow = (entry: ListedDismissal, names?: LeadNames) =>
  `${entry.id} (${title(entry.severity)}, ${reasonLabel(entry.reason)}${byText(entry, names)}${reopenedText(entry)}): ${noteText(entry)}`;

/** "1 Critical, 4 Low": what a cut list left out, from `all` (every one) less those `shown`. */
const leftOutText = (
  shown: ReadonlyArray<ListedDismissal>,
  all: ReadonlyArray<SeverityTally>,
  more: number
) => {
  const { bySeverity, unknown } = leftOutOf(shown, all, more);
  const parts = bySeverity.map(({ severity, count }) => `${count} ${title(severity)}`);

  return [...parts, ...(unknown > 0 ? [`${unknown} not counted by Severity`] : [])].join(", ");
};

/**
 * The Lead's dismissals as lines under `indent`, highest Severity first so a cut never drops a
 * higher one for a lower (V-398). `total` counts any left out, `bySeverity` how many at each.
 */
const dismissedLines = (
  rows: ReadonlyArray<ListedDismissal>,
  total: number,
  bySeverity: ReadonlyArray<SeverityTally>,
  indent: string,
  names?: LeadNames
): ReadonlyArray<string> => {
  if (total === 0) return [];

  const shown = rows
    .toSorted((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity])
    .slice(0, DISMISSALS_SHOWN);

  const more = total - shown.length;

  return [
    `${indent}Dismissed by the lead, not the user (${total}):`,
    ...shown.map((row) => `${indent}  ${dismissedRow(row, names)}`),
    ...(more > 0
      ? [
          `${indent}  … and ${more} more left out (${leftOutText(shown, bySeverity, more)}): vulnerabilities { status: "dismissed", checkout: "all" } lists the standing ones.`,
        ]
      : []),
  ];
};

/** The Lead's dismissals a Count reading lists (ADR 0146); none when it lists none. */
export const leadDismissedLines = (
  reading: LoopReading | null | undefined,
  indent = "  ",
  names?: LeadNames
): ReadonlyArray<string> =>
  reading == null || !LoopReading.guards.Count(reading)
    ? []
    : dismissedLines(
        reading.leadDismissed ?? [],
        reading.leadDismissedTotal ?? (reading.leadDismissed ?? []).length,
        reading.leadDismissedBySeverity ?? severityCounts(reading.leadDismissed ?? []),
        indent,
        names
      );

/**
 * The Constellation's completion: every record its Lead dismissed (`leadDismissalsOf` over the
 * Workspace's rows), so none made outside a count Loop or after its last reading is left out.
 */
export const leadDismissalLines = (
  entries: ReadonlyArray<ListedDismissal>,
  indent = "",
  names?: LeadNames
): ReadonlyArray<string> =>
  dismissedLines(entries, entries.length, severityCounts(entries), indent, names);

const roundOf = (loop: Loop, round: number): LoopRound | undefined =>
  loop.rounds.find((r) => r.round === round);

/** The reading after `round`, said against the Round before it; "" before the check. */
export const roundReading = (loop: Loop, round: number) => {
  const reading = roundOf(loop, round)?.reading;

  return reading == null ? "" : readingText(reading, roundOf(loop, round - 1)?.reading);
};

const statusText = (loop: Loop) =>
  Match.value(loop.status).pipe(
    Match.when("running", () => ""),
    Match.when("exited", () => ` · exited after round ${loop.round}`),
    Match.when(
      "capped",
      () => ` · cap reached · stopped after round ${loop.round} · waiting on the lead`
    ),
    Match.when(
      "unchecked",
      () => ` · check did not run · stopped after round ${loop.round} · waiting on the lead`
    ),
    Match.when("ended", () => ` · ended by ${loop.endedBy ?? "the lead"} in round ${loop.round}`),
    Match.exhaustive
  );

/**
 * The status lines for a Loop: its Round, condition, last reading and what it waits on. `held`:
 * the reader is a pair of running paired Sweeps, and the Loop's readings are not its to read.
 */
export const loopStatusLines = (
  loop: Loop,
  held = false,
  names?: LeadNames
): ReadonlyArray<string> => {
  const last = loop.rounds.findLast((r) => r.reading !== null);

  const lines = [
    `  Loop · round ${loop.round} of ${loop.cap} · ${conditionText(loop.until)}${statusText(loop)}`,
  ];

  if (held) return [...lines, "  Its readings are held from you until your paired Sweeps settle."];

  if (last !== undefined)
    lines.push(
      `  Round ${last.round} read: ${roundReading(loop, last.round)}${last.after === null ? "" : ` · checked after ${last.after}`}${remainingText(last.reading)}${agreementText(last.reading)}`,
      ...leadDismissedLines(last.reading, "    ", names)
    );

  if (loop.handedUpAt !== null)
    lines.push(
      `  Handed up to the user${loop.handedUpReason === null ? "" : `: ${shown(loop.handedUpReason)}`}`
    );

  return lines;
};

/** What the Lead is told when a Loop starts a Round, exits or stops. */
export const loopNotificationLine = (
  record: ConstellationRecord,
  item: Extract<NotificationItem, { _tag: "Loop" }>,
  allow?: WorkerText,
  names?: LeadNames
) => {
  const found = loopOf(record.graph, item.taskId);

  if (found === undefined) return `${item.taskId}: loop ${item.outcome}.`;
  const loop = projectLoop(allow, record, found);

  const read = (round: number) => {
    const text = roundReading(loop, round);

    return text === "" ? "" : ` Round ${round} read: ${text}.`;
  };

  return Match.value(item.outcome).pipe(
    Match.when(
      "round",
      () =>
        `${item.taskId}: round ${item.round} of ${loop.cap} started (${conditionText(loop.until)}).${read(item.round - 1)}${agreementText(roundOf(loop, item.round - 1)?.reading)} Its Tasks are ready again: map this round's fix Tasks under ${item.taskId} and dispatch.`
    ),
    Match.when("exited", () =>
      [
        `${item.taskId}: exit condition met after round ${item.round} (${conditionText(loop.until)}).${read(item.round)}${remainingText(roundOf(loop, item.round)?.reading)} The Loop is done.`,
        ...leadDismissedLines(roundOf(loop, item.round)?.reading, "  ", names),
      ].join("\n")
    ),
    Match.when(
      "capped",
      () =>
        `${item.taskId}: cap reached. Stopped after round ${item.round} of ${loop.cap}.${read(item.round)}${agreementText(roundOf(loop, item.round)?.reading)} Raise its cap or end it with loop; hand it up if the user should decide.`
    ),
    Match.when(
      "unchecked",
      () =>
        `${item.taskId}: its check did not run after round ${item.round}.${read(item.round)} Fix the cause and recheck it with loop, or end it; hand it up if the user should decide.`
    ),
    Match.exhaustive
  );
};

const who = (e: { readonly by: "user" | "lead" }) => (e.by === "user" ? "the user" : "the lead");

/**
 * One entry per Loop event for the Lead's "what changed" list; a reading or an exit adds the
 * Lead's dismissals on lines of their own. `loop` is the event's Loop as it stands.
 */
export const loopEventLine = (e: LoopEvent, loop?: Loop, names?: LeadNames): string =>
  Match.value(e).pipe(
    Match.tagsExhaustive({
      LoopChecked: (x) =>
        [
          `${x.taskId}: round ${x.round} checked · ${readingText(x.reading)}${x.met ? " · met" : ""}.`,
          ...leadDismissedLines(x.reading, "  ", names),
        ].join("\n"),
      LoopCheckStarted: (x) => `${x.taskId}: round ${x.round} check started.`,
      LoopCheckSpawned: (x) => `${x.taskId}: round ${x.round} check running.`,
      LoopCheckSettled: (x) => `${x.taskId}: round ${x.round} check run settled (${x.outcome}).`,
      LoopRoundStarted: (x) => `${x.taskId}: round ${x.round} started.`,
      LoopExited: (x) =>
        [
          `${x.taskId}: exited after round ${x.round}.`,
          ...(loop === undefined
            ? []
            : leadDismissedLines(roundOf(loop, x.round)?.reading, "  ", names)),
        ].join("\n"),
      LoopStopped: (x) =>
        `${x.taskId}: stopped after round ${x.round} (${x.cause === "cap" ? "cap reached" : "check did not run"}).`,
      LoopCapRaised: (x) => `${x.taskId}: cap raised to ${x.cap} by ${who(x)}.`,
      LoopTightened: (x) =>
        `${x.taskId}: exit condition tightened by ${who(x)} in round ${x.round}: ${conditionText(x.until)}.`,
      LoopRecheckRequested: (x) => `${x.taskId}: recheck of round ${x.round} asked by ${who(x)}.`,
      LoopEnded: (x) => `${x.taskId}: ended by ${who(x)} in round ${x.round}.`,
      LoopHandedUp: (x) => `${x.taskId}: handed up to the user.`,
    })
  );
