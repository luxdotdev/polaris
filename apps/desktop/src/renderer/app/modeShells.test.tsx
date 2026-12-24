/**
 * The lazy modes' first open (ENG-905): before the chunk arrives the mode draws its shell (the
 * Workspace bar and its frames, never an empty box); once warmed it draws the mode at once.
 * The real wrappers, over chunks whose imports the test controls.
 */
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import type { ComponentType, ReactNode } from "react";
import { closeReviewSubject } from "../routes/review.ts";
import { modeChunk } from "../shell/modeChunk.ts";
import { dataModeOver } from "../features/data/ui/LazyDataMode.tsx";
import { editModeOver } from "../features/editor/explorer/ui/LazyEditMode.tsx";
import { requestsModeOver } from "../features/requests/ui/LazyRequestsMode.tsx";
import { reviewViewOver } from "../features/review/ui/LazyReview.tsx";
import { tracesModeOver } from "../features/traces/ui/LazyTracesMode.tsx";
import { drawerKey, updateDrawer } from "../features/terminal/store.ts";
import {
  emptyDrawer,
  putTab,
  SHELL_TAB,
  type TerminalTab,
} from "../features/terminal/model/tabs.ts";
import { FIXTURE_CHECKOUT } from "../features/traces/preview/fixtures.ts";
import type { AppState } from "../store/store.ts";
import { AT, providers } from "../features/traces/ui/mode.testing.tsx";

const DRAWER = drawerKey(AT.hostKey, FIXTURE_CHECKOUT.workspaceId);

afterEach(() => {
  cleanup();
  updateDrawer(DRAWER, () => emptyDrawer);
});

const never = () => new Promise<never>(() => undefined);

const mount = (node: ReactNode, change: (state: AppState) => Partial<AppState> = () => ({})) => {
  const { store, wrapper: Wrapper } = providers({
    watch: () => () => undefined,
    get: never,
    span: never,
    compare: never,
  });

  store.setState(change);

  return render(<Wrapper>{node}</Wrapper>);
};

const Loaded = () => <div data-testid="mode-loaded" />;

const subject = { kind: "session", hostKey: AT.hostKey, sessionId: AT.sessionId } as const;

/** A chunk that never arrives, or one the warm-up has already loaded. */
const chunkOf = async <M,>(module: M, warm: boolean) => {
  const chunk = modeChunk(() => (warm ? Promise.resolve(module) : never()));

  if (warm) await chunk.load();

  return chunk;
};

const MODES: ReadonlyArray<{
  name: string;
  sidebar: string;
  panel: string;
  view: (warm: boolean) => Promise<ComponentType>;
}> = [
  {
    name: "Data",
    sidebar: "Data",
    panel: "Data panel",
    view: async (warm) =>
      dataModeOver(await chunkOf({ DataMode: Loaded, openEditsShelf: () => undefined }, warm)),
  },
  {
    name: "Traces",
    sidebar: "Traces",
    panel: "Traces panel",
    view: async (warm) => tracesModeOver(await chunkOf({ TracesMode: Loaded }, warm)),
  },
  {
    name: "Requests",
    sidebar: "Requests",
    panel: "Requests panel",
    view: async (warm) => requestsModeOver(await chunkOf({ RequestsMode: Loaded }, warm)),
  },
  {
    name: "Edit",
    sidebar: "Explorer",
    panel: "Editor",
    view: async (warm) => editModeOver(await chunkOf({ EditMode: Loaded }, warm)),
  },
];

const Review = async (warm: boolean) => {
  const View = reviewViewOver(await chunkOf({ ReviewView: Loaded }, warm));

  return () => <View subject={subject} onBack={closeReviewSubject} />;
};

for (const mode of MODES) {
  test(`${mode.name}: the Workspace bar, sidebar and panel show while its chunk loads`, async () => {
    const View = await mode.view(false);

    mount(<View />);

    const main = screen.getByRole("main");

    expect(main.getAttribute("aria-busy")).toBe("true");
    // The Workspace bar stays: the fixture's Workspace chip is on screen.
    expect(screen.getAllByText("ledger").length).toBeGreaterThan(0);
    expect(within(main).getByRole("complementary", { name: mode.sidebar })).not.toBeNull();
    expect(within(main).getByRole("region", { name: mode.panel })).not.toBeNull();
  });
}

const shell: TerminalTab = {
  key: SHELL_TAB,
  title: "ledger",
  cwd: "/Users/lucas/code/ledger",
  argv: null,
  sessionId: null,
  terminalId: "term-1",
  status: { kind: "live" },
};

test("Edit with its terminal open: the shell draws the terminal card at its height, over a status strip", async () => {
  const View = editModeOver(await chunkOf({ EditMode: Loaded }, false));

  // Tucked is Orchestrate's: Edit still shows the terminal.
  updateDrawer(DRAWER, (d) => ({ ...putTab(d, shell), height: 333, tucked: true }));
  mount(<View />);

  const terminal = screen.getByRole("region", { name: "Terminal" });

  expect(terminal.querySelector<HTMLElement>("[style]")?.style.height).toBe("333px");
  expect(screen.queryByTestId("shell-status-strip")).not.toBeNull();
});

test("Edit with its terminal hidden: the shell draws no terminal card or strip", async () => {
  const View = editModeOver(await chunkOf({ EditMode: Loaded }, false));

  updateDrawer(DRAWER, (d) => ({ ...putTab(d, shell), open: false }));
  mount(<View />);

  expect(screen.queryByRole("region", { name: "Terminal" })).toBeNull();
  expect(screen.queryByTestId("shell-status-strip")).toBeNull();
});

/** Vega Studio on a Daemon from before Traces and Requests. */
const olderDaemon = (state: AppState): Partial<AppState> => ({
  hosts: state.hosts.map((h) => ({ ...h, status: { ...h.status, capabilities: [] } })),
});

test.each([
  ["Traces", "traces-unsupported", "Traces need a newer daemon on Vega Studio"],
  ["Requests", "requests-unsupported", "Requests need a newer daemon on Vega Studio"],
])("%s on an older Daemon: the shell already says to update it", async (name, testId, title) => {
  const View = await MODES.find((m) => m.name === name)!.view(false);

  mount(<View />, olderDaemon);

  expect(screen.getByRole("main").getAttribute("aria-busy")).toBe("true");
  expect(screen.getByTestId(testId).textContent).toContain(title);
  expect(screen.queryByRole("complementary", { name })).toBeNull();
});

test("Review: the queue, centre panel and risk column show while its chunk loads", async () => {
  const View = await Review(false);

  mount(<View />);

  expect(screen.getByRole("navigation", { name: "Review queue" }).textContent).toBe("Review");
  expect(screen.getByRole("region", { name: "Review panel" })).not.toBeNull();
  expect(screen.getByRole("complementary", { name: "Risk summary" })).not.toBeNull();
});

// React.lazy would suspend once even on a loaded chunk, and hold the shell for its reveal throttle.
for (const mode of [...MODES, { name: "Review", view: Review }]) {
  test(`${mode.name}: once warmed, the first open draws the mode, not its shell`, async () => {
    const View = await mode.view(true);

    mount(<View />);

    expect(screen.queryByTestId("mode-loaded")).not.toBeNull();
    expect(document.querySelector('[aria-busy="true"]')).toBeNull();
  });
}
