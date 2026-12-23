import "../../test/dom.testing.ts";
// The app's own load order: the shell's slots before the features that read them.
import "../../app/slots.tsx";
import { BackgroundTask, SessionId, type SessionState } from "@polaris/protocol";
import { forEveryCombination } from "@polaris/view-state/testing";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import { standInBridge } from "../../features/bridge.ts";
import { restoreDismissed } from "../../features/needs-you/dismissed.ts";
import { createCommandRegistry } from "../../routes/commands.ts";
import { hostModel, hostView } from "../../routes/fixtures.testing.ts";
import { createNavigation, disposeNavigations } from "../../routes/navigation.testing.ts";
import type { SessionEntry } from "../../store/hostModel.ts";
import { approval } from "../../store/fixtures.testing.ts";
import { type AppState, initialState } from "../../store/store.ts";
import { installFakeBridge } from "../../test/bridge.testing.ts";
import { AppProvider } from "../hooks.ts";
import { CompactSessionRow, SessionRow } from "./SessionRow.tsx";

// Bound at call time: a top-level `screen` binds before dom.testing.ts gives a document.
const screen = { get: () => within(document.body) };

beforeEach(() => {
  installFakeBridge();
});

afterEach(() => {
  cleanup();
  // A test that dismisses must not leave later ones calm.
  restoreDismissed();
  standInBridge(null);
  disposeNavigations();
});

const entryOf = (state: SessionState, asks: boolean, watchTurn = false): SessionEntry => {
  const found = [...hostModel([{ id: "w", sessions: [{ id: "s", state }] }]).sessions.values()][0];

  if (found === undefined) throw new Error("fixture has no session");

  return { ...found, pendingApprovals: asks ? [approval] : [], watchTurn };
};

/** The row over a Host whose feed holds `entry`, so Needs You sees what the row shows. */
const mountWithNav = (row: React.ReactNode, ...entries: ReadonlyArray<SessionEntry>) => {
  const model = hostModel([{ id: "w" }]);

  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [hostView("local")],
    hostModels: {
      local:
        entries.length === 0
          ? model
          : { ...model, sessions: new Map(entries.map((e) => [e.session.id, e])) },
    },
  }));

  const navigation = createNavigation({ app: store, storage: null });

  render(
    <AppProvider
      value={{
        connection: {
          store,
          openSession: () => () => undefined,
          setDensity: () => undefined,
          setAppearance: () => undefined,
        },
        navigation,
        commands: createCommandRegistry({ platform: "mac" }),
      }}
    >
      <TooltipProvider>{row}</TooltipProvider>
    </AppProvider>
  );

  return {
    navigation,
    store,
    row: () => screen.get().getByText("s").closest("[data-session-row]"),
  };
};

const mount = (row: React.ReactNode, ...entries: ReadonlyArray<SessionEntry>) =>
  mountWithNav(row, ...entries).row();

describe("a session row's parts agree (16-4)", () => {
  test("a dismissed session that asks for approval reads calm in its line too", () => {
    const row = mount(
      <SessionRow hostKey="local" entry={entryOf("idle", true)} now={0} dismissed />
    );

    expect(row?.getAttribute("data-state")).toBe("idle");
    expect(row?.textContent).not.toContain("Wants to");
  });

  test("a dismissed Failed session's line doesn't say it failed while its tile says idle", () => {
    const row = mount(
      <SessionRow hostKey="local" entry={entryOf("failed", false)} now={0} dismissed />
    );

    expect(row?.getAttribute("data-state")).toBe("idle");
    expect(row?.textContent).not.toContain("Failed");
  });

  test("a compact row honours a dismissal as the full row and the machine tab do", () => {
    const row = mount(
      <CompactSessionRow
        hostKey="local"
        entry={entryOf("idle", true)}
        now={0}
        meta="2m"
        dismissed
      />
    );

    expect(row?.getAttribute("data-state")).toBe("idle");
    expect(row?.className).not.toContain("needs-you");
  });
});

describe("a row's hover card and state come from its one view (LA-P2)", () => {
  test.each([
    ["full", false],
    ["compact", true],
  ] as const)("a Watch Turn session's %s row reads idle", (_, compact) => {
    const entry = entryOf("working", false, true);

    const row = mount(
      compact ? (
        <CompactSessionRow hostKey="local" entry={entry} now={0} meta="2m" />
      ) : (
        <SessionRow hostKey="local" entry={entry} now={0} />
      )
    );

    expect(row?.getAttribute("data-state")).toBe("idle");
  });

  /** Another session that asks, never dismissed: its card opening is the wait. */
  const control = (): SessionEntry => {
    const asking = entryOf("needs-you", true);

    return { ...asking, session: { ...asking.session, id: SessionId.make("t"), title: "t" } };
  };

  test.each([
    ["full", false],
    ["compact", true],
  ] as const)("a dismissed %s row opens no card where one that isn't does", async (_, compact) => {
    const entry = entryOf("needs-you", true);
    const other = control();

    const Row = ({ of, dismissed }: { readonly of: SessionEntry; readonly dismissed: boolean }) =>
      compact ? (
        <CompactSessionRow hostKey="local" entry={of} now={0} meta="2m" dismissed={dismissed} />
      ) : (
        <SessionRow hostKey="local" entry={of} now={0} dismissed={dismissed} />
      );

    const row = mount(
      <>
        <Row of={entry} dismissed />
        <Row of={other} dismissed={false} />
      </>,
      entry,
      other
    );

    const rowOf = (title: string) => screen.get().getByText(title).closest("[data-session-row]");

    for (const target of [row, rowOf("t")]) if (target !== null) fireEvent.pointerEnter(target);

    // Both were entered together, the dismissed one first: had it a card, it would be open too.
    await waitFor(() => expect(screen.get().queryAllByTestId("needs-you-hover")).not.toEqual([]));

    const cards = screen.get().getAllByTestId("needs-you-hover");

    expect(cards.map((card) => within(card).queryByText("t") !== null)).toEqual([true]);
  });
});

test("a row is the selected one exactly when its session is the one on stage (LA-M2)", () => {
  const entry = entryOf("idle", false);

  const { navigation, row } = mountWithNav(
    <SessionRow hostKey="local" entry={entry} now={0} />,
    entry
  );

  navigation.actions.selectSession({ hostKey: "local", sessionId: entry.session.id });

  forEveryCombination(
    {
      mode: ["orchestrate", "edit", "review"],
      settings: [null, { section: "hosts", adding: false }],
      pane: ["session", "new-session"],
      shared: [null, { hostKey: "shared:friend", sessionId: SessionId.make("s") }],
    } as const,
    (choice) => {
      act(() => navigation.store.setState(choice));

      const onStage =
        choice.mode === "orchestrate" &&
        choice.settings === null &&
        choice.pane === "session" &&
        choice.shared === null;

      expect(row()?.getAttribute("aria-current")).toBe(String(onStage));
    }
  );
});

test("an Idle row waiting on its tasks says so, and in Compact the wait takes the age's place (LA-M3)", () => {
  const task = new BackgroundTask({ id: "t", kind: "subagent", description: "indexing" });
  const plain = entryOf("idle", false);
  const waits = { ...plain, session: { ...plain.session, backgroundTasks: [task] } };

  forEveryCombination(
    { density: ["calm", "balanced", "compact"], waiting: [false, true] } as const,
    ({ density, waiting }) => {
      const entry = waiting ? waits : plain;
      const { store } = mountWithNav(<SessionRow hostKey="local" entry={entry} now={0} />, entry);

      try {
        act(() => store.setState({ density }));
        const meta = screen.get().getByTestId("row-state");

        expect(meta.getAttribute("aria-label")).toBe(waiting ? "waiting" : "idle");
        expect(meta.textContent === "waiting").toBe(waiting && density === "compact");
      } finally {
        cleanup();
      }
    }
  );
});
