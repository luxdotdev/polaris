/**
 * A Loop's header in words (DESIGN.md, Constellation → Loops): the Round stepper, the exit
 * condition's chip, its last reading, and the cap-reached, exited and earlier-Round states.
 */
import {
  DISMISSAL_REASON_LABELS,
  DismissalReason,
  type LeftOut,
  leftOutOf,
  type Severity,
  SEVERITY_RANK,
} from "@polaris/protocol";
import { Match, Schema } from "effect";
import { clock } from "../copy.ts";
import type { TaskGlyphKind, Tone } from "../look.ts";
import type { AttemptData, LoopData, LoopRoundData } from "../types.ts";

/** A stepper pip: Rounds run, the Round shown, Rounds left, and Rounds not needed. */
export type Pip = "run" | "shown" | "left" | "skipped";

/** A piece of the chip's words; `code` is the command, in mono. */
export interface ChipPart {
  readonly text: string;
  readonly code?: boolean;
}

export type LoopReadingView =
  | { readonly kind: "text"; readonly text: string; readonly failed: boolean }
  | {
      readonly kind: "severity";
      readonly badges: ReadonlyArray<{ readonly severity: Severity; readonly count: number }>;
    };

export type LoopAction = "raise-cap" | "recheck" | "end";

/** One record the Loop's Lead dismissed (ADR 0146), as the count reading lists it. */
export interface LeadDismissedView {
  readonly id: string;
  readonly severity: Severity;
  /** "False positive"; a reason this Client doesn't know reads as sent. */
  readonly reason: string;
  /** Cut at 500 characters by the reading; the record's `lastLeadDismissal` has it whole. */
  readonly note: string;
  readonly reopened: boolean;
  /** The other Constellation whose Lead made it; absent when this Loop's own Lead did. */
  readonly by?: string;
}

/** The reading's Lead dismissals; `more` counts those the reading left out. */
export interface LeadDismissedList {
  readonly entries: ReadonlyArray<LeadDismissedView>;
  readonly more: number;
  /** Those left out by Severity, highest first. */
  readonly leftOut: LeftOut;
}

export interface LoopView {
  readonly taskId: string;
  readonly status: LoopData["status"];
  readonly round: number;
  readonly cap: number;
  /** The Round the stepper shows: the current one unless the user stepped back. */
  readonly shown: number;
  readonly earlier: boolean;
  /** At most `PIPS` pips around the shown Round; `elided` says which ends were cut. */
  readonly pips: ReadonlyArray<Pip>;
  readonly elided: { readonly before: boolean; readonly after: boolean };
  readonly chip: { readonly parts: ReadonlyArray<ChipPart>; readonly met: boolean };
  /** "· not met" after the chip: the shown reading did not hold and the Loop is stopped. */
  readonly notMet: boolean;
  readonly reading: LoopReadingView | null;
  /** Records the Lead dismissed to reach this reading; null when none. */
  readonly leadDismissed: LeadDismissedList | null;
  /** The reading line's right end: "checked after C1", "rounds 4 and 5 not needed · 16:28". */
  readonly aside: string | null;
  /** The state lane's word in place of the tally; null while running. */
  readonly state: { readonly word: string; readonly tone: Tone; readonly detail: string } | null;
  readonly glyph: TaskGlyphKind | null;
  /** The line under the reading: why it stopped, or the earlier Round's span. */
  readonly note: string | null;
  readonly actions: ReadonlyArray<LoopAction>;
}

const title = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

/** The condition in its own words; once it held, without "until". */
export const conditionParts = (until: LoopData["until"], met: boolean): ReadonlyArray<ChipPart> => {
  const lead = met ? "" : "until ";

  return Match.value(until).pipe(
    Match.tagsExhaustive({
      Command: ({ command }) => [
        ...(met ? [] : [{ text: "until" }]),
        { text: command, code: true },
        { text: "passes" },
      ],
      Count: ({ of, atMost }) => [
        {
          text:
            atMost === 0
              ? `${lead}no open vulnerability ≥ ${title(of.severity)}`
              : `${lead}at most ${atMost} open ${atMost === 1 ? "vulnerability" : "vulnerabilities"} ≥ ${title(of.severity)}`,
        },
      ],
      Checks: () => [{ text: `${lead}every check on the round's claims passes` }],
    })
  );
};

type Reading = NonNullable<LoopRoundData["reading"]>;

const figure = (reading: Reading | null | undefined) =>
  reading == null
    ? null
    : Match.value(reading).pipe(
        Match.tagsExhaustive({
          Command: ({ count }) => count ?? null,
          Count: ({ count }) => count,
          Checks: ({ failed }) => failed.length,
        })
      );

const was = (previous: Reading | null | undefined) => {
  const before = figure(previous);

  return before === null ? "" : ` · was ${before}`;
};

const bySeverity = (a: { severity: Severity }, b: { severity: Severity }) =>
  SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];

/** A reading as its line: a command's exit and summary, or a count's Severity badges. */
export const readingView = (reading: Reading, previous?: Reading | null): LoopReadingView =>
  Match.value(reading).pipe(
    Match.tagsExhaustive({
      Command: ({ exitCode, summary }): LoopReadingView =>
        exitCode === null
          ? { kind: "text", text: `not run · ${summary}`, failed: false }
          : {
              kind: "text",
              text: `exit ${exitCode}${summary === "" || summary === "passed" ? "" : ` · ${summary}`}${was(previous)}`,
              failed: false,
            },
      Count: ({ count, breakdown, summary }): LoopReadingView => {
        if (count === null)
          return { kind: "text", text: `not counted · ${summary ?? "no reading"}`, failed: false };
        const badges = (breakdown ?? []).filter((b) => b.count > 0).toSorted(bySeverity);

        return badges.length === 0
          ? { kind: "text", text: "none open", failed: false }
          : { kind: "severity", badges };
      },
      Checks: ({ checks, claims, failed }): LoopReadingView => {
        if (checks === 0) return { kind: "text", text: "no checks reported", failed: false };

        return failed.length === 0
          ? { kind: "text", text: `${checks} checks on ${claims} claims passed`, failed: false }
          : {
              kind: "text",
              text: `${failed.length} of ${checks} checks failed · ${failed.join(", ")}${was(previous)}`,
              failed: true,
            };
      },
    })
  );

/** A count reading's Lead dismissals, with how many it left out (`leadDismissedTotal`). */
export const leadDismissedOf = (reading: Reading | null | undefined): LeadDismissedList | null => {
  if (reading == null) return null;

  return Match.value(reading).pipe(
    Match.tag("Count", ({ leadDismissed, leadDismissedTotal, leadDismissedBySeverity }) => {
      const entries = leadDismissed ?? [];
      const total = Math.max(leadDismissedTotal ?? entries.length, entries.length);

      if (total === 0) return null;

      return {
        entries: entries.map((e) => ({
          ...e,
          reason: Schema.is(DismissalReason)(e.reason)
            ? DISMISSAL_REASON_LABELS[e.reason]
            : e.reason,
        })),
        more: total - entries.length,
        leftOut: leftOutOf(entries, leadDismissedBySeverity ?? [], total - entries.length),
      };
    }),
    Match.orElse(() => null)
  );
};

const roundOf = (loop: LoopData, round: number) => loop.rounds.find((r) => r.round === round);

/** The latest Round at or before `round` that has a reading. */
const readRound = (loop: LoopData, round: number) =>
  loop.rounds.findLast((r) => r.round <= round && r.reading !== null);

/** The most pips a stepper draws; a longer Loop shows the ones around the shown Round. */
export const PIPS = 7;

/** The first and last Round the stepper draws a pip for, never more than `PIPS`. */
const pipWindow = (cap: number, shown: number) => {
  const first = Math.max(1, Math.min(shown - Math.floor(PIPS / 2), cap - PIPS + 1));

  return { first, last: Math.min(cap, first + PIPS - 1) };
};

const pipsOf = (loop: LoopData, shown: number) => {
  const { first, last } = pipWindow(loop.cap, shown);

  const pips = Array.from({ length: last - first + 1 }, (_, n): Pip => {
    const round = first + n;

    if (round === shown) return "shown";

    if (round <= loop.round) return "run";

    return loop.status === "exited" || loop.status === "ended" ? "skipped" : "left";
  });

  return { pips, elided: { before: first > 1, after: last < loop.cap } };
};

/** "round 5", "rounds 4 and 5", "rounds 4 to 9": the Rounds after `round`, up to the cap. */
const skippedText = (loop: LoopData) => {
  const from = loop.round + 1;
  const left = loop.cap - loop.round;

  if (left <= 0) return null;

  if (left === 1) return `round ${from} not needed`;

  return `rounds ${from} ${left === 2 ? "and" : "to"} ${loop.cap} not needed`;
};

const asideOf = (loop: LoopData, shown: number, read: LoopRoundData | undefined) => {
  if (read === undefined) return null;

  if (shown !== loop.round) return read.round === shown ? `at the end of round ${shown}` : null;

  if (loop.status === "exited") {
    const parts = [skippedText(loop), read.checkedAt === null ? null : clock(read.checkedAt)];

    return parts.filter((p) => p !== null).join(" · ") || null;
  }

  return read.after === null ? `checked after round ${read.round}` : `checked after ${read.after}`;
};

const who = (by: LoopData["endedBy"]) => (by === "user" ? "you" : "the lead");

const stateOf = (loop: LoopData): LoopView["state"] => {
  const handed = loop.handedUpAt !== null;

  return Match.value(loop.status).pipe(
    Match.when("running", () => null),
    Match.when("exited", () => ({
      word: "done",
      tone: "accepted" as const,
      detail: `in round ${loop.round}`,
    })),
    Match.when("capped", () =>
      handed
        ? { word: "needs you", tone: "needs-you" as const, detail: "cap reached" }
        : { word: "cap reached", tone: "neutral" as const, detail: "" }
    ),
    Match.when("unchecked", () =>
      handed
        ? { word: "needs you", tone: "needs-you" as const, detail: "check not run" }
        : { word: "check not run", tone: "neutral" as const, detail: "" }
    ),
    Match.when("ended", () => ({
      word: "ended",
      tone: "faint" as const,
      detail: `in round ${loop.round}`,
    })),
    Match.exhaustive
  );
};

const glyphOf = (loop: LoopData): TaskGlyphKind | null => {
  if (loop.handedUpAt !== null && (loop.status === "capped" || loop.status === "unchecked"))
    return "needs-you";

  return Match.value(loop.status).pipe(
    Match.when("capped", (): TaskGlyphKind => "blocked"),
    Match.when("unchecked", (): TaskGlyphKind => "blocked"),
    Match.when("exited", (): TaskGlyphKind => "accepted"),
    Match.orElse(() => null)
  );
};

const waitingOn = (loop: LoopData) =>
  loop.handedUpAt === null
    ? "waiting on the lead"
    : `the lead handed it to you${loop.handedUpReason === null ? "" : `: ${loop.handedUpReason}`}`;

const stopNote = (loop: LoopData) =>
  Match.value(loop.status).pipe(
    Match.when("capped", () => `Stopped after round ${loop.round} · ${waitingOn(loop)}`),
    Match.when(
      "unchecked",
      () => `The check didn't run after round ${loop.round} · ${waitingOn(loop)}`
    ),
    Match.when(
      "ended",
      () =>
        `Ended by ${who(loop.endedBy)} in round ${loop.round}${loop.endedReason == null ? "" : ` · ${loop.endedReason}`}`
    ),
    Match.orElse(() => null)
  );

const attemptsWord = (n: number) => `${n} ${n === 1 ? "attempt" : "attempts"}`;

/** "Round 1 · 15:02 to 15:38 · 5 attempts": an earlier Round's span and its Attempts. */
const spanNote = (loop: LoopData, shown: number, attempts: number) => {
  const round = roundOf(loop, shown);
  const end = roundOf(loop, shown + 1)?.startedAt ?? round?.checkedAt ?? null;

  const span =
    round === undefined
      ? null
      : end === null
        ? `from ${clock(round.startedAt)}`
        : `${clock(round.startedAt)} to ${clock(end)}`;

  return [`Round ${shown}`, span, attemptsWord(attempts)].filter((p) => p !== null).join(" · ");
};

const actionsOf = (loop: LoopData): ReadonlyArray<LoopAction> =>
  Match.value(loop.status).pipe(
    Match.when("capped", (): ReadonlyArray<LoopAction> => ["raise-cap", "end"]),
    Match.when("unchecked", (): ReadonlyArray<LoopAction> => ["recheck", "end"]),
    Match.orElse(() => [])
  );

/** The Round a stepper may show: from 1 to the current Round. */
export const clampRound = (loop: LoopData, round: number | undefined) =>
  Math.min(loop.round, Math.max(1, round ?? loop.round));

/**
 * The Loop's header at Round `shown` (the current one by default); `attempts` are the
 * Attempts under the Loop, for an earlier Round's count.
 */
export const loopView = (
  loop: LoopData,
  shownRound: number | undefined,
  attempts: ReadonlyArray<AttemptData>
): LoopView => {
  const shown = clampRound(loop, shownRound);
  const earlier = shown !== loop.round;
  const read = readRound(loop, shown);
  const shownReading = earlier ? roundOf(loop, shown) : read;
  const met = loop.status === "exited" && !earlier;
  const stopped = loop.status === "capped" || loop.status === "unchecked";

  return {
    taskId: loop.taskId,
    status: loop.status,
    round: loop.round,
    cap: loop.cap,
    shown,
    earlier,
    ...pipsOf(loop, shown),
    chip: { parts: conditionParts(loop.until, met), met },
    notMet: shownReading?.met === false && (earlier || stopped),
    reading:
      read?.reading == null
        ? null
        : readingView(read.reading, roundOf(loop, read.round - 1)?.reading),
    leadDismissed: leadDismissedOf(read?.reading),
    aside: asideOf(loop, shown, read),
    state: stateOf(loop),
    glyph: glyphOf(loop),
    note: earlier
      ? spanNote(loop, shown, attempts.filter((a) => a.round === shown).length)
      : stopNote(loop),
    actions: earlier ? [] : actionsOf(loop),
  };
};
