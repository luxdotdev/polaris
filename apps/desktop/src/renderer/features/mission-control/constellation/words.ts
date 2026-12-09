/**
 * Mission Control's Constellation copy, built on the tab's own state and attention words
 * (DESIGN.md, Constellation) so a Task reads the same in both places.
 */
import { pluralize } from "../../constellation/model/copy.ts";
import { ATTENTION_WORD, STATE_WORD } from "../../constellation/model/look.ts";
import {
  type GroupLine,
  type GroupsOverflow,
  type InPlayOverflow,
  type InPlayState,
  IN_PLAY_ORDER,
  type LoopLine,
  type NeedsYouWorker,
} from "../model/types.ts";

/** IN PLAY's state words: the tab's "needs you", "in review", "blocked" and "working". */
export const IN_PLAY_WORD: Readonly<Record<InPlayState, string>> = {
  "needs-you": ATTENTION_WORD.approval,
  review: STATE_WORD.review,
  blocked: STATE_WORD.blocked,
  working: STATE_WORD.working,
};

/** A nested worker's words: "asks you" or "handed to you". */
export const ASK_WORD: Readonly<Record<NeedsYouWorker["ask"], string>> = {
  asks: ATTENTION_WORD.question,
  handed: ATTENTION_WORD.handed,
};

/** "lead · 32 workers" */
export const leadLine = (workers: number) => `lead · ${pluralize(workers, "worker")}`;

/** "53/116 accepted" */
export const acceptedLine = (accepted: number, total: number) => `${accepted}/${total} accepted`;

/** "+ 3 in review · 2 blocked · 23 working", in IN PLAY's order; null when nothing was left out. */
export const inPlayOverflowLine = (overflow: InPlayOverflow): string | null => {
  const parts = IN_PLAY_ORDER.flatMap((state) =>
    overflow[state] === 0 ? [] : [`${overflow[state]} ${IN_PLAY_WORD[state]}`]
  );

  return parts.length === 0 ? null : `+ ${parts.join(" · ")}`;
};

/** "↻ Security sweep round 2 of 3" */
export const loopLine = (line: LoopLine) => `↻ ${line.name} round ${line.round} of ${line.cap}`;

/** A group's tally after its bar: "4/20 done". */
export const groupTally = (line: GroupLine) => `${line.done}/${line.total} done`;

/** "+ 6 groups, 2 done"; null when every group has a line. */
export const groupsOverflowLine = (overflow: GroupsOverflow): string | null =>
  overflow.groups === 0 ? null : `+ ${pluralize(overflow.groups, "group")}, ${overflow.done} done`;
