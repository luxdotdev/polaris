/** The Lead's `loop` tool as a row (DESIGN.md, Polaris tools; Constellation → Loops). */
import { Match, Predicate } from "effect";
import type { LoopInput, Until } from "./inputs.ts";
import type { Built, Segment } from "./types.ts";

const title = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

type Count = Pick<Extract<typeof Until.Type, { _tag: "Count" }>, "of" | "atMost">;

const countText = ({ of, atMost }: Count) =>
  `${atMost === undefined || atMost === 0 ? "no" : `at most ${atMost}`} open ${atMost !== undefined && atMost > 1 ? "vulnerabilities" : "vulnerability"} ≥ ${title(of?.severity ?? "high")}`;

/** A Loop's condition and cap in the plan's well: "loop until `bun run lint` passes · cap 4". */
export const loopNote = (
  loop: { readonly until?: typeof Until.Type; readonly cap?: number } | null | undefined
): ReadonlyArray<Segment> => {
  if (loop == null) return [];
  const cap = loop.cap === undefined ? "" : ` · cap ${loop.cap}`;

  const until: ReadonlyArray<Segment> =
    loop.until === undefined
      ? [{ text: `loop${cap}` }]
      : Match.value(loop.until).pipe(
          Match.tagsExhaustive({
            Command: ({ command }): ReadonlyArray<Segment> => [
              { text: "loop until" },
              { text: command ?? "a command", mono: true },
              { text: `passes${cap}` },
            ],
            Count: (count): ReadonlyArray<Segment> => [
              { text: `loop until ${countText(count)}${cap}` },
            ],
            Checks: (): ReadonlyArray<Segment> => [
              { text: `loop until every check on the round's claims passes${cap}` },
            ],
          })
        );

  return until;
};

type Head = Built["head"];

const head = (
  verbs: Head["verbs"],
  task: string | undefined,
  detail: ReadonlyArray<Segment>,
  caption: string | null
): Head => ({
  verbs,
  subject: task === undefined ? null : { text: task, mono: true },
  detail,
  caption,
});

const reasonWell = (reason: string | null | undefined): Built["well"] =>
  reason == null || reason === "" ? null : { kind: "fields", text: reason, rows: [], checks: [] };

/** "Ended L1", "Raised L1's cap · to 6 rounds", "Tightened L1 to no open vulnerability ≥ Medium", "Rechecked L1", "Handed L1 up to you". */
export const loop = ({ task, action }: typeof LoopInput.Type): Built => {
  const links = task === undefined ? [] : [{ label: `Open ${task}`, taskId: task }];

  if (action === undefined)
    return { head: head(["Changing", "Changed", "change"], task, [], null), well: null, links };

  return Match.value(action).pipe(
    Match.tagsExhaustive({
      End: ({ reason }): Built => ({
        head: head(["Ending", "Ended", "end"], task, [], "no new round starts"),
        well: reasonWell(reason),
        links,
      }),
      RaiseCap: ({ cap }): Built => ({
        head: head(
          ["Raising the cap of", "Raised the cap of", "raise the cap of"],
          task,
          cap === undefined ? [] : [{ text: `to ${cap} rounds` }],
          "the next round starts"
        ),
        well: null,
        links,
      }),
      Tighten: ({ until }): Built => ({
        head: head(
          ["Tightening", "Tightened", "tighten"],
          task,
          // Only a count can be tightened; the Daemon refuses any other condition.
          until !== undefined && Predicate.isTagged(until, "Count")
            ? [{ text: `to ${countText(until)}` }]
            : [],
          "the next check reads it"
        ),
        well: null,
        links,
      }),
      Recheck: (): Built => ({
        head: head(["Rechecking", "Rechecked", "recheck"], task, [], null),
        well: null,
        links,
      }),
      HandUp: ({ reason }): Built => ({
        head: head(["Handing up", "Handed up", "hand up"], task, [], "you decide"),
        well: reasonWell(reason),
        links,
      }),
    })
  );
};
