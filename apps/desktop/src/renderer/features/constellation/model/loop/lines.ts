/**
 * What a Loop's header row shows under its reading (02-7): its actions, the End confirm, or
 * the reading's aside and note. One view from every input, so the confirm can't outlive the stop
 * it was asked on.
 */
import { Data } from "effect";
import type { LoopAction, LoopView } from "./view.ts";

/** "End this loop?" asked at one stop: this Loop, at this Round, in this status. */
export interface EndConfirm {
  readonly taskId: string;
  readonly round: number;
  readonly status: LoopView["status"];
}

export interface LoopLinesInput {
  readonly view: Pick<
    LoopView,
    "taskId" | "round" | "status" | "actions" | "earlier" | "aside" | "note"
  >;
  /** The viewer acts as the Lead. */
  readonly lead: boolean;
  /** The row offers actions at all (false in Mission Control's drill-in). */
  readonly actions: boolean;
  readonly confirm: EndConfirm | null;
}

export type LoopLines = Data.TaggedEnum<{
  /** Nothing to do here: the reading's aside, and the stop or earlier Round's note. */
  Reading: { readonly aside: string | null; readonly note: string | null; readonly back: boolean };
  /** Stopped, for the Lead: Raise cap or Check again, and End loop. */
  Acting: { readonly actions: ReadonlyArray<LoopAction>; readonly note: string | null };
  /** End loop was pressed at this very stop: the confirm in place of the note. */
  ConfirmingEnd: { readonly aside: string | null };
}>;

export const LoopLines = Data.taggedEnum<LoopLines>();

/** The stop `view` is at, as a confirm would name it. */
export const stopOf = (view: LoopLinesInput["view"]): EndConfirm => ({
  taskId: view.taskId,
  round: view.round,
  status: view.status,
});

const sameStop = (a: EndConfirm, b: EndConfirm) =>
  a.taskId === b.taskId && a.round === b.round && a.status === b.status;

export const loopLinesOf = ({ view, lead, actions, confirm }: LoopLinesInput): LoopLines => {
  const offered = lead && actions && !view.earlier && view.actions.length > 0;

  if (!offered)
    return LoopLines.Reading({ aside: view.aside, note: view.note, back: view.earlier });

  if (view.actions.includes("end") && confirm !== null && sameStop(confirm, stopOf(view)))
    return LoopLines.ConfirmingEnd({ aside: view.aside });

  return LoopLines.Acting({ actions: view.actions, note: view.note });
};
