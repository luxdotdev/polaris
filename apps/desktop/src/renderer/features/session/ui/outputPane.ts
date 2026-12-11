/**
 * Which pane Output shows under its tab strip (11-5): always the pressed tab's, or that pane
 * waiting for what it needs. Changes shows only under Changes, never as the fallback for a miss.
 */
import { Data } from "effect";
import type { ShownTab } from "../output/front/index.ts";

export type OutputPane = Data.TaggedEnum<{
  Subagent: Record<never, never>;
  Changes: Record<never, never>;
  Lead: { readonly tab: "constellation" | "logbook" };
  Data: Record<never, never>;
  Traces: Record<never, never>;
  Browser: Record<never, never>;
  Simulator: Record<never, never>;
  Aside: Record<never, never>;
  /** The pressed tab's body can't show yet: the session's Snapshot, or the tab's data, is coming. */
  Waiting: Record<never, never>;
}>;

export const OutputPane = Data.taggedEnum<OutputPane>();

export interface OutputPaneInput {
  /** The front tab (the machine, resolved against what the session can show). */
  readonly front: ShownTab;
  /** A Subagent's tab covers every other tab. */
  readonly subagent: boolean;
  /** The session's Snapshot is in. */
  readonly session: boolean;
  /** The Data tab's body has its Turn and data. */
  readonly data: boolean;
  readonly traces: boolean;
  /** The session leads a Constellation and draws its own panes. */
  readonly lead: boolean;
}

const when = (ready: boolean, pane: OutputPane): OutputPane =>
  ready ? pane : OutputPane.Waiting();

export const outputPaneOf = (input: OutputPaneInput): OutputPane => {
  if (input.subagent) return OutputPane.Subagent();

  switch (input.front) {
    case "changes":
      return OutputPane.Changes();
    case "aside":
      return OutputPane.Aside();
    case "browser":
      return when(input.session, OutputPane.Browser());
    case "simulator":
      return when(input.session, OutputPane.Simulator());
    case "data":
      return when(input.data, OutputPane.Data());
    case "traces":
      return when(input.traces, OutputPane.Traces());
    case "constellation":
    case "logbook":
      return when(input.lead, OutputPane.Lead({ tab: input.front }));
  }
};
