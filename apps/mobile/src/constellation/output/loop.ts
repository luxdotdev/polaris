/**
 * A Loop's exit condition in words, as the Desktop App's chip has it (DESIGN.md, Constellation →
 * Loops): "until every check on the round's claims passes", then without "until" once it held.
 */
import type { Constellation, ExitCondition, Severity } from "@polaris/protocol";
import { Match } from "effect";

type Loop = NonNullable<Constellation["loops"]>[number];

/** A piece of the chip's words; `code` is the command, in mono. */
export interface ChipPart {
  readonly text: string;
  readonly code: boolean;
}

export interface LoopChip {
  readonly parts: ReadonlyArray<ChipPart>;
  /** The condition held, so the Loop exited: a ✓ leads the chip. */
  readonly met: boolean;
  /** "· not met": the last reading didn't hold and the Loop stopped. */
  readonly notMet: boolean;
}

const words = (text: string): ChipPart => ({ text, code: false });

const severityName = (severity: Severity) =>
  `${severity.charAt(0).toUpperCase()}${severity.slice(1)}`;

const partsOf = (until: ExitCondition, met: boolean): ReadonlyArray<ChipPart> => {
  const lead = met ? "" : "until ";

  return Match.value(until).pipe(
    Match.tagsExhaustive({
      Command: ({ command }) => [
        ...(met ? [] : [words("until")]),
        { text: command, code: true },
        words("passes"),
      ],
      Count: ({ of, atMost }) => {
        const open = atMost === 0 ? "no open" : `at most ${atMost} open`;
        const noun = atMost > 1 ? "vulnerabilities" : "vulnerability";

        return [words(`${lead}${open} ${noun} ≥ ${severityName(of.severity)}`)];
      },
      Checks: () => [words(`${lead}every check on the round's claims passes`)],
    })
  );
};

export const loopChip = (loop: Loop): LoopChip => {
  const met = loop.status === "exited";
  const stopped = loop.status === "capped" || loop.status === "unchecked";
  const read = loop.rounds.findLast((r) => r.round <= loop.round && r.reading !== null);

  return { parts: partsOf(loop.until, met), met, notMet: stopped && read?.met === false };
};
