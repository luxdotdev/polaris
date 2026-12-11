/**
 * Explicit view state (ADR 0145) for the Browser tab's body (01-4): main's tabs and the toolbar's
 * machine resolve to what the pane shows, the URL bar's text and mode, and the toolbar's buttons.
 */
import { Data } from "effect";
import type { BrowserTab } from "../../../shared/browserContract.ts";
import { type BarContext, type BarTarget, targetOf } from "./bar.ts";
import type { BrowserTabs } from "./model.ts";

export type PaneView = Data.TaggedEnum<{
  /** Main's Snapshot hasn't arrived: none yet isn't none at all. */
  NotReady: Record<never, never>;
  /** No tabs: the empty state, and the URL bar opens one. */
  Empty: Record<never, never>;
  /** Tabs but none active (a Closed before main's Activated): the strip alone. */
  Settling: Record<never, never>;
  Showing: { readonly tab: BrowserTab };
}>;

export const PaneView = Data.taggedEnum<PaneView>();

export const paneOf = (tabs: BrowserTabs): PaneView => {
  const active = tabs.tabs.find((t) => t.tabId === tabs.active);

  if (active !== undefined) return PaneView.Showing({ tab: active });

  if (tabs.tabs.length > 0) return PaneView.Settling();

  return tabs.ready ? PaneView.Empty() : PaneView.NotReady();
};

export interface BarView {
  /** What ↵ acts on. */
  readonly target: BarTarget;
  /** The tab shown, which back, forward, reload, pick and DevTools act on. */
  readonly tab: BrowserTab | null;
  /** The user's text for `target`, else null (the bar shows the tab's URL). */
  readonly draft: string | null;
  readonly failed: boolean;
  /** Typing a URL is the one thing to do: the empty state, and the + button. */
  readonly autoFocus: boolean;
  readonly picking: boolean;
  readonly devtoolsOpen: boolean;
}

/** Reads the bar against the pane as it renders now, so a fold the machine hasn't heard can't leak. */
export const barOf = (bar: BarContext, pane: PaneView): BarView => {
  const shown = PaneView.$is("Showing")(pane) ? pane.tab : null;
  const target = targetOf({ adding: bar.adding, active: shown?.tabId ?? null });

  return {
    target,
    tab: shown,
    draft: bar.draft?.on === target ? bar.draft.text : null,
    failed: bar.failed === target,
    autoFocus: bar.adding || PaneView.$is("Empty")(pane),
    picking: shown !== null && bar.picking?.on === shown.tabId && !shown.agentDriving,
    devtoolsOpen: shown !== null && bar.devtools.includes(shown.tabId),
  };
};
