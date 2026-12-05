import "../../../../test/dom.testing.ts";
import { SessionId, TurnItem } from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import { hostModel } from "../../../../routes/fixtures.testing.ts";
import { createCommandRegistry } from "../../../../routes/commands.ts";
import { createNavigation, type SessionTarget } from "../../../../routes/navigation.ts";
import { AppProvider } from "../../../../shell/hooks.ts";
import { type AppState, type Connection, initialState } from "../../../../store/store.ts";
import { polarisToolView } from "../../model/polarisTools/index.ts";
import { PolarisTool, SessionTargetContext } from "./index.tsx";

afterEach(cleanup);

const searched = TurnItem.cases.ToolCall.make({
  id: "h1",
  name: "mcp__polaris__search_history",
  input: { query: "flaky", scope: "host" },
  output: [
    '1 matches for "flaky" in 9 Turns of 2 sessions, newest first.',
    '- s-abc "Fix the flaky test" · Turn 4 · 2026-11-09T13:52:00Z · reply: it was a race',
    "Next: Continue.",
  ].join("\n"),
  status: "completed",
});

test("a session read_history read by id reads by its title on the row and the foot, never its id", () => {
  const id = "session_bfc65d59-a3cc-4d58-bc1f-b53482b0b4d7";
  const title = "Working directory and git branch";

  const store = createStore<AppState>(() => ({
    ...initialState,
    hostModels: { pi: hostModel([{ id: "w1", sessions: [{ id, state: "idle", title }] }]) },
  }));

  const navigation = createNavigation({ app: store, storage: null });

  const view = polarisToolView(
    TurnItem.cases.ToolCall.make({
      id: "h2",
      name: "mcp__polaris__read_history",
      input: { session: id, turns: 1 },
      output: `Session ${id}\n## Turn 1 · completed\nAssistant: Done.\nNext: Continue.`,
      status: "completed",
    })
  );

  if (view === null) throw new Error("read_history is a Polaris tool");

  const screen = render(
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
      <TooltipProvider>
        <SessionTargetContext.Provider
          value={{ hostKey: "pi", sessionId: SessionId.make("s-lead") }}
        >
          <PolarisTool id="h2" view={view} hue="claude" />
        </SessionTargetContext.Provider>
      </TooltipProvider>
    </AppProvider>
  );

  fireEvent.click(screen.getByRole("button", { name: `Read ${title} · last 1 Turn` }));

  expect(screen.getByRole("button", { name: `Open ${title}` })).not.toBeNull();
  expect(screen.container.innerHTML).not.toContain("bfc65d59");
});

test("a session a history search names opens from the row, on the row's Host", () => {
  const store = createStore<AppState>(() => initialState);
  const navigation = createNavigation({ app: store, storage: null });
  const opened: Array<SessionTarget> = [];

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  const view = polarisToolView(searched);

  if (view === null) throw new Error("search_history is a Polaris tool");

  const screen = render(
    <AppProvider
      value={{
        connection,
        navigation: {
          ...navigation,
          actions: { ...navigation.actions, selectSession: (t) => opened.push(t) },
        },
        commands: createCommandRegistry({ platform: "mac" }),
      }}
    >
      <TooltipProvider>
        <SessionTargetContext.Provider
          value={{ hostKey: "pi", sessionId: SessionId.make("s-lead") }}
        >
          <PolarisTool id="h1" view={view} hue="claude" />
        </SessionTargetContext.Provider>
      </TooltipProvider>
    </AppProvider>
  );

  fireEvent.click(screen.getByRole("button", { name: /Searched history for/ }));
  fireEvent.click(screen.getByRole("button", { name: "Fix the flaky test" }));

  expect(opened).toEqual([{ hostKey: "pi", sessionId: SessionId.make("s-abc") }]);
  expect(screen.getByText("it was a race")).not.toBeNull();
});

test("a setting keyed by Workspace ids reads their names, never the ids", () => {
  const polaris = "6f1c2b9e-4d3a-4e8b-9c7d-1a2b3c4d5e6f";
  const dcai = "0a9b8c7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d";

  const store = createStore<AppState>(() => ({
    ...initialState,
    hostModels: {
      pi: hostModel([
        { id: polaris, name: "polaris" },
        { id: dcai, name: "dcai" },
      ]),
    },
  }));

  const value = { [polaris]: { kind: "on-archive" }, [dcai]: { kind: "never" } };

  const view = polarisToolView(
    TurnItem.cases.ToolCall.make({
      id: "s1",
      name: "mcp__polaris__settings",
      input: { verb: "set", key: "attachments.workspaces", value },
      output: "Set attachments.workspaces.\nNext: Continue.",
      status: "completed",
    })
  );

  if (view === null) throw new Error("settings is a Polaris tool");

  const screen = render(
    <AppProvider
      value={{
        connection: {
          store,
          openSession: () => () => undefined,
          setDensity: () => undefined,
          setAppearance: () => undefined,
        },
        navigation: createNavigation({ app: store, storage: null }),
        commands: createCommandRegistry({ platform: "mac" }),
      }}
    >
      <TooltipProvider>
        <SessionTargetContext.Provider
          value={{ hostKey: "pi", sessionId: SessionId.make("s-lead") }}
        >
          <PolarisTool id="s1" view={view} hue="claude" />
        </SessionTargetContext.Provider>
      </TooltipProvider>
    </AppProvider>
  );

  expect(screen.getByText("polaris, dcai set")).not.toBeNull();
  expect(screen.container.innerHTML).not.toMatch(/6f1c2b9e|0a9b8c7d/);
});
