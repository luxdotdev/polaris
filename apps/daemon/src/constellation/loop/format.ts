/** A Loop in words (DESIGN.md, Constellation → Loops): its condition, readings and status. */
import {
  DISMISSAL_REASON_LABELS,
  ExitCondition,
  type LeadDismissedEntry,
  type Loop,
  LoopReading,
  type LoopRound,
  type NotificationItem,
} from "@polaris/protocol";
import { Match } from "effect";
import type { ConstellationRecord } from "../../store/constellation.ts";
import { frameInline } from "../delivery/framing.ts";
import type { LoopEvent } from "./fold.ts";
import { loopOf } from "./model.ts";

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

const title = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

/** The exit condition in words, with the Command quoted. */
export const conditionText = (until: ExitCondition) =>
  ExitCondition.match(until, {
    Command: ({ command }) => `until ${frameInline(command)} passes`,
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

/** What the condition last read, with the Round before it: "12 errors · was 31". */
export const readingText = (reading: LoopReading, previous?: LoopReading | null) =>
  LoopReading.match(reading, {
    Command: ({ exitCode, summary }) => {
      if (exitCode === null) return `not run: ${frameInline(summary)}`;

      return `${summary === "" ? `exit ${exitCode}` : frameInline(summary)}${was(previous)}`;
    },
    Count: ({ count, breakdown, summary }) => {
      if (count === null)
        return `not counted: ${summary == null ? "no reading" : frameInline(summary)}`;
      const parts = breakdown.filter((b) => b.count > 0).map((b) => `${b.count} ${b.severity}`);

      return `${count} open${parts.length === 0 ? "" : ` (${parts.join(", ")})`}${was(previous)}`;
    },
    Checks: ({ checks, failed }) => {
      if (checks === 0) return "no checks reported";

      if (failed.length === 0) return `${plural(checks, "check")} passed`;

      return `${failed.length} of ${plural(checks, "check")} failed (${failed.map(frameInline).join(", ")})${was(previous)}`;
    },
  });

const remainingText = (reading: LoopReading | null | undefined) => {
  if (reading == null || !LoopReading.guards.Count(reading) || reading.remaining.length === 0)
    return "";

  const rows = reading.remaining.map(
    ({ id, severity, preExisting }) =>
      `${id} (${title(severity)}${preExisting ? ", pre-existing" : ""})`
  );

  const more = (reading.remainingTotal ?? rows.length) - rows.length;

  return ` Still open: ${rows.join(", ")}${more > 0 ? ` and ${more} more` : ""}.`;
};

const reasonLabel = (reason: string) =>
  Object.entries(DISMISSAL_REASON_LABELS).find(([key]) => key === reason)?.[1] ?? reason;

const dismissedRow = (entry: LeadDismissedEntry) =>
  `${entry.id} (${title(entry.severity)}, ${reasonLabel(entry.reason)}${entry.reopened ? ", reopened by the user, counted again" : ""}): ${frameInline(entry.note)}`;

/** `rows` in words, "" for none; `total` counts any a reading left out. */
const dismissedText = (rows: ReadonlyArray<LeadDismissedEntry>, total = rows.length) => {
  if (rows.length === 0) return "";
  const more = total - rows.length;

  return ` Dismissed by the lead, not the user: ${rows.map(dismissedRow).join("; ")}${more > 0 ? ` and ${more} more` : ""}.`;
};

/** The Lead's dismissals a Count reading lists (ADR 0146); "" when it lists none. */
export const leadDismissedText = (reading: LoopReading | null | undefined) =>
  reading == null || !LoopReading.guards.Count(reading)
    ? ""
    : dismissedText(reading.leadDismissed ?? [], reading.leadDismissedTotal);

/**
 * The Constellation's completion: every record its Lead dismissed (`leadDismissalsOf` over the
 * Workspace's rows), so none made outside a count Loop or after its last reading is left out.
 */
export const leadDismissalLines = (
  entries: ReadonlyArray<LeadDismissedEntry>
): ReadonlyArray<string> => {
  const text = dismissedText(entries);

  return text === "" ? [] : [text.trimStart()];
};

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
export const loopStatusLines = (loop: Loop, held = false): ReadonlyArray<string> => {
  const last = loop.rounds.findLast((r) => r.reading !== null);

  const lines = [
    `  Loop · round ${loop.round} of ${loop.cap} · ${conditionText(loop.until)}${statusText(loop)}`,
  ];

  if (held) return [...lines, "  Its readings are held from you until your paired Sweeps settle."];

  if (last !== undefined)
    lines.push(
      `  Round ${last.round} read: ${roundReading(loop, last.round)}${last.after === null ? "" : ` · checked after ${last.after}`}${remainingText(last.reading)}${leadDismissedText(last.reading)}`
    );

  if (loop.handedUpAt !== null)
    lines.push(
      `  Handed up to the user${loop.handedUpReason === null ? "" : `: ${frameInline(loop.handedUpReason)}`}`
    );

  return lines;
};

/** What the Lead is told when a Loop starts a Round, exits or stops. */
export const loopNotificationLine = (
  record: ConstellationRecord,
  item: Extract<NotificationItem, { _tag: "Loop" }>
) => {
  const loop = loopOf(record.graph, item.taskId);

  if (loop === undefined) return `${item.taskId}: loop ${item.outcome}.`;

  const read = (round: number) => {
    const text = roundReading(loop, round);

    return text === "" ? "" : ` Round ${round} read: ${text}.`;
  };

  return Match.value(item.outcome).pipe(
    Match.when(
      "round",
      () =>
        `${item.taskId}: round ${item.round} of ${loop.cap} started (${conditionText(loop.until)}).${read(item.round - 1)} Its Tasks are ready again: map this round's fix Tasks under ${item.taskId} and dispatch.`
    ),
    Match.when(
      "exited",
      () =>
        `${item.taskId}: exit condition met after round ${item.round} (${conditionText(loop.until)}).${read(item.round)}${remainingText(roundOf(loop, item.round)?.reading)}${leadDismissedText(roundOf(loop, item.round)?.reading)} The Loop is done.`
    ),
    Match.when(
      "capped",
      () =>
        `${item.taskId}: cap reached. Stopped after round ${item.round} of ${loop.cap}.${read(item.round)} Raise its cap or end it with loop; hand it up if the user should decide.`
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

/** One line per Loop event for the Lead's "what changed" list. */
export const loopEventLine = (e: LoopEvent): string =>
  Match.value(e).pipe(
    Match.tagsExhaustive({
      LoopChecked: (x) =>
        `${x.taskId}: round ${x.round} checked · ${readingText(x.reading)}${x.met ? " · met" : ""}.`,
      LoopCheckStarted: (x) => `${x.taskId}: round ${x.round} check started.`,
      LoopCheckSpawned: (x) => `${x.taskId}: round ${x.round} check running.`,
      LoopCheckSettled: (x) => `${x.taskId}: round ${x.round} check run settled (${x.outcome}).`,
      LoopRoundStarted: (x) => `${x.taskId}: round ${x.round} started.`,
      LoopExited: (x) => `${x.taskId}: exited after round ${x.round}.`,
      LoopStopped: (x) =>
        `${x.taskId}: stopped after round ${x.round} (${x.cause === "cap" ? "cap reached" : "check did not run"}).`,
      LoopCapRaised: (x) => `${x.taskId}: cap raised to ${x.cap} by ${who(x)}.`,
      LoopRecheckRequested: (x) => `${x.taskId}: recheck of round ${x.round} asked by ${who(x)}.`,
      LoopEnded: (x) => `${x.taskId}: ended by ${who(x)} in round ${x.round}.`,
      LoopHandedUp: (x) => `${x.taskId}: handed up to the user.`,
    })
  );
