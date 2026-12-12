/**
 * Which pane Output shows under its tab strip (11-5): always the pressed tab's, or that pane
 * waiting for what it needs. Changes shows only under Changes, never as the fallback for a miss.
 * Each pane carries what its body draws, so no call site checks it again beside the view.
 */
import { Data } from "effect";
import type { ReactNode } from "react";
import type { ShownTab } from "../output/front/index.ts";

export type LeadPaneTab = Extract<ShownTab, "constellation" | "logbook">;

/** A Lead's own tabs, before Changes, and their panes. */
export interface OutputLead {
  /** `on`: the tab on screen; null while a Subagent's tab covers them all. */
  readonly tabs: (on: ShownTab | null) => ReactNode;
  readonly pane: (tab: LeadPaneTab) => ReactNode;
  /** Actions in the header while a Lead's pane shows. */
  readonly actions: ReactNode;
}

/** `S` the shown Subagent, `X` the session's Snapshot, `D` and `T` the Data and Traces bodies. */
export type OutputPane<S, X, D, T> = Data.TaggedEnum<{
  Subagent: { readonly subagent: S };
  Changes: Record<never, never>;
  Lead: { readonly tab: LeadPaneTab; readonly lead: OutputLead };
  Data: { readonly data: D };
  Traces: { readonly traces: T };
  Browser: { readonly session: X };
  Simulator: { readonly session: X };
  Aside: Record<never, never>;
  /** The pressed tab's body can't show yet: the session's Snapshot, or the tab's data, is coming. */
  Waiting: { readonly tab: ShownTab };
}>;

interface OutputPaneDef extends Data.TaggedEnum.WithGenerics<4> {
  readonly taggedEnum: OutputPane<this["A"], this["B"], this["C"], this["D"]>;
}

export const OutputPane = Data.taggedEnum<OutputPaneDef>();

export interface OutputPaneInput<S, X, D, T> {
  /** The front tab (the machine, resolved against what the session can show). */
  readonly front: ShownTab;
  /** A Subagent's tab covers every other tab. */
  readonly subagent: S | null;
  /** The session's Snapshot, once it is in. */
  readonly session: X | null;
  /** The Data tab's body, once it has its Turn and data. */
  readonly data: D | null;
  readonly traces: T | null;
  /** The session leads a Constellation and draws its own panes. */
  readonly lead: OutputLead | null;
}

const waitingOr = <V, P>(tab: ShownTab, value: V | null, pane: (value: V) => P) =>
  value === null ? OutputPane.Waiting({ tab }) : pane(value);

export const outputPaneOf = <S, X, D, T>(
  input: OutputPaneInput<S, X, D, T>
): OutputPane<S, X, D, T> => {
  if (input.subagent !== null) return OutputPane.Subagent({ subagent: input.subagent });
  const { front } = input;

  switch (front) {
    case "changes":
      return OutputPane.Changes();
    case "aside":
      return OutputPane.Aside();
    case "browser":
      return waitingOr(front, input.session, (session) => OutputPane.Browser({ session }));
    case "simulator":
      return waitingOr(front, input.session, (session) => OutputPane.Simulator({ session }));
    case "data":
      return waitingOr(front, input.data, (data) => OutputPane.Data({ data }));
    case "traces":
      return waitingOr(front, input.traces, (traces) => OutputPane.Traces({ traces }));
    case "constellation":
    case "logbook":
      return waitingOr(front, input.lead, (lead) => OutputPane.Lead({ tab: front, lead }));
  }
};

/** The tab pressed over the pane; null while a Subagent's tab covers them all. */
export const pressedTab = <S, X, D, T>(pane: OutputPane<S, X, D, T>): ShownTab | null =>
  OutputPane.$match(pane, {
    Subagent: () => null,
    Changes: () => "changes" as const,
    Lead: ({ tab }) => tab,
    Data: () => "data" as const,
    Traces: () => "traces" as const,
    Browser: () => "browser" as const,
    Simulator: () => "simulator" as const,
    Aside: () => "aside" as const,
    Waiting: ({ tab }) => tab,
  });
