/**
 * What the Constellation tab shows (02-6): nothing mapped yet, or the rail with its completion
 * card, its "nothing matches" line and the header's progress. One view for the body and header.
 */
import type { ConstellationState } from "@polaris/protocol";
import { Data } from "effect";

export interface TabBodyInput {
  readonly tasks: number;
  readonly proposals: number;
  readonly state: ConstellationState;
  /** A filter chip other than All, or a query, is on. */
  readonly filtering: boolean;
  /** The rail's rows after filters and folds. */
  readonly rows: number;
}

export type TabBody = Data.TaggedEnum<{
  /** Nothing mapped yet in a Constellation still going: "No tasks yet". */
  NoTasks: Record<never, never>;
  Rail: {
    /** A completed or archived Constellation: its completion card heads the rail. */
    readonly card: boolean;
    /** A filter hides every row: say so, rather than a blank rail. */
    readonly nothingMatches: boolean;
    /** The header's progress strip and Stats: only once there are Tasks to count. */
    readonly progress: boolean;
  };
}>;

export const TabBody = Data.taggedEnum<TabBody>();

export const tabBodyOf = ({ tasks, proposals, state, filtering, rows }: TabBodyInput): TabBody => {
  const done = state === "completed" || state === "archived";

  if (tasks === 0 && proposals === 0 && !done) return TabBody.NoTasks();

  return TabBody.Rail({ card: done, nothingMatches: filtering && rows === 0, progress: tasks > 0 });
};

/** The header's progress and Stats show exactly where the body says there are Tasks to count. */
export const progressShown = (body: TabBody) => TabBody.$is("Rail")(body) && body.progress;

/** One row is current (the selection, else the focus); the focused row keeps a lighter fill. */
export const railMarks = (selected: string | null, focused: string | null) => {
  const current = selected ?? focused;

  return { current, focused: focused === current ? null : focused };
};
