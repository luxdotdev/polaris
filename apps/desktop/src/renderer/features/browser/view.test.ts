import type { SessionId } from "@polaris/protocol";
import { forEveryCombination } from "@polaris/view-state/testing";
import { expect, test } from "bun:test";
import {
  BrowserTab,
  type BrowserTabId,
  BrowserTabOpener,
} from "../../../shared/browserContract.ts";
import type { BarContext, BarTarget } from "./bar.ts";
import type { BrowserTabs } from "./model.ts";
import { barOf, paneOf, PaneView } from "./view.ts";

// SAFETY: test ids.
const A = "a" as BrowserTabId;

// SAFETY: test ids.
const B = "b" as BrowserTabId;

const tab = (tabId: BrowserTabId, agentDriving: boolean) =>
  new BrowserTab({
    tabId,
    // SAFETY: test id.
    sessionId: "s" as SessionId,
    url: `https://${tabId}.example/`,
    title: null,
    loading: false,
    canGoBack: false,
    canGoForward: false,
    hostAddress: false,
    agentDriving,
    openedBy: BrowserTabOpener.cases.User.make({}),
  });

const TARGETS: ReadonlyArray<BarTarget | null> = [null, "new", A, B];

const TAB_SETS: ReadonlyArray<ReadonlyArray<BrowserTabId>> = [[], [A], [A, B]];

const DEVTOOLS: ReadonlyArray<ReadonlyArray<BrowserTabId>> = [[], [A], [B]];

const DOMAINS = {
  ready: [false, true],
  tabs: TAB_SETS,
  active: [null, A, B],
  driving: [false, true],
  adding: [false, true],
  draft: TARGETS,
  failed: TARGETS,
  picking: [null, A, B],
  devtools: DEVTOOLS,
};

type Input = {
  readonly [K in keyof typeof DOMAINS]: (typeof DOMAINS)[K][number];
};

const tabsOf = (i: Input): BrowserTabs => ({
  ready: i.ready,
  tabs: i.tabs.map((id) => tab(id, i.driving && id === i.active)),
  active: i.active,
});

const barIn = (i: Input): BarContext => ({
  adding: i.adding,
  active: i.active,
  driving: [],
  draft: i.draft === null ? null : { on: i.draft, text: "docs.example" },
  sent: null,
  failed: i.failed,
  picking: i.picking === null ? null : { attempt: 1, on: i.picking },
  devtools: i.devtools,
});

/** The tab main has shown: listed and active. */
const shownOf = (i: Input) => (i.active !== null && i.tabs.includes(i.active) ? i.active : null);

/** The pane each input calls for, written from the inputs rather than from `paneOf`'s order. */
const expectedPane = (i: Input) => {
  if (shownOf(i) !== null) return "Showing";

  if (i.tabs.length > 0) return "Settling";

  return i.ready ? "Empty" : "NotReady";
};

test("the empty state shows exactly when main said there are no tabs; a tab shows exactly when it's listed and active", () => {
  const seen = new Set<string>();

  forEveryCombination(DOMAINS, (i) => {
    const pane = paneOf(tabsOf(i));

    seen.add(pane._tag);
    expect(pane._tag).toBe(expectedPane(i));
    expect(PaneView.$is("Showing")(pane) ? pane.tab.tabId : null).toBe(shownOf(i));
  });
  expect([...seen].sort()).toEqual(["Empty", "NotReady", "Settling", "Showing"]);
});

test("the bar acts on the shown tab unless adding, and shows only its own draft and failure", () => {
  forEveryCombination(DOMAINS, (i) => {
    const bar = barOf(barIn(i), paneOf(tabsOf(i)));
    const shown = shownOf(i);
    const target = i.adding || shown === null ? "new" : shown;

    expect(bar.target).toBe(target);
    expect(bar.draft !== null).toBe(i.draft === target);
    expect(bar.failed).toBe(i.failed === target);
    // Autofocus only where typing a URL is the one thing to do: never between a Closed and an Activated.
    expect(bar.autoFocus).toBe(i.adding || (i.ready && i.tabs.length === 0));
  });
});

test("pick mode and DevTools read the shown tab's own state, and a driven tab never shows a pick", () => {
  forEveryCombination(DOMAINS, (i) => {
    const bar = barOf(barIn(i), paneOf(tabsOf(i)));
    const shown = shownOf(i);

    expect(bar.picking).toBe(shown !== null && i.picking === shown && !i.driving);
    expect(bar.devtoolsOpen).toBe(shown !== null && i.devtools.includes(shown));
  });
});
