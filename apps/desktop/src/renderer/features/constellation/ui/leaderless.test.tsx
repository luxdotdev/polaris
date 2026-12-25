import "../../../test/dom.testing.ts";
// Loaded first, as the app does: Output alone enters the shell's import cycle mid-way.
import "../../../app/slots.tsx";
import { AgentSession, type ConstellationState, type SessionState } from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import { Commands } from "../../../commands.ts";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { seq, session as sessionFixture } from "../../../store/fixtures.testing.ts";
import { modelFromSnapshot } from "../../../store/hostModel.ts";
import { asPlain } from "../../../store/plain.ts";
import { type AppState, initialState } from "../../../store/store.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { c1Record, LEAD } from "../preview/graph.ts";
import { emptyConstellations } from "../model/types.ts";
import { ConstellationTab } from "./ConstellationTab.tsx";

afterEach(() => {
  cleanup();
  standInBridge(null);
});

const HOST = "leaderless-host";

const mount = (state: ConstellationState, lead: SessionState) => {
  const bridge = installFakeBridge();
  const record = c1Record({ state });

  const hostWith = (leadState: SessionState) => ({
    [HOST]: modelFromSnapshot({
      sequence: seq(1),
      workspaces: [],
      worktrees: [],
      sessions: [
        {
          session: new AgentSession({ ...asPlain(sessionFixture), id: LEAD, state: leadState }),
          pendingApprovals: [],
          lastTurnPreview: null,
          subagents: [],
        },
      ],
    }),
  });

  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [hostView(HOST, "connected")],
    hostModels: hostWith(lead),
    constellations: {
      [HOST]: { ...emptyConstellations, byId: new Map([[record.constellation.id, record]]) },
    },
  }));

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
        <ConstellationTab hostKey={HOST} record={record} />
      </TooltipProvider>
    </AppProvider>
  );

  return {
    screen,
    bridge,
    line: () => screen.queryByTestId("constellation-leaderless"),
    leadIs: (next: SessionState) => act(() => store.setState({ hostModels: hostWith(next) })),
  };
};

test("a leaderless Constellation says so and unarchives its lead (ENG-1262)", async () => {
  const { screen, bridge, line, leadIs } = mount("running", "archived");

  expect(line()?.textContent).toContain("Leaderless · its lead is archived");

  await act(async () => screen.getByRole("button", { name: "Unarchive lead" }).click());
  expect(bridge.sent("dispatch").map((d) => d.command)).toEqual([
    Commands.UnarchiveSession({ sessionId: LEAD }),
  ]);

  leadIs("idle");
  expect(line()).toBeNull();
});

test.each([
  ["running", "idle"],
  ["completed", "archived"],
] as const)("a %s Constellation whose lead is %s has no leaderless line", (state, lead) => {
  expect(mount(state, lead).line()).toBeNull();
});
