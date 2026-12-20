import "../../test/dom.testing.ts";
// The app loads its slots first; shell/commands.ts reaches them through a cycle.
import "../../app/slots.tsx";
import { SessionId } from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, render, within } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { forEveryCombination } from "@polaris/view-state/testing";
import { createStore } from "zustand/vanilla";
import { standInBridge } from "../../features/bridge.ts";
import { emptyConstellations } from "../../features/constellation/model/types.ts";
import { restoreDismissed } from "../../features/needs-you/dismissed.ts";
import { C1, HOSTS, LEAD_SESSION, MODELS } from "../../features/sessions/preview/fixtures.ts";
import { createCommandRegistry } from "../../routes/commands.ts";
import { createNavigation } from "../../routes/navigation.ts";
import { stageOf, viewedOf } from "../../routes/stage.ts";
import type { HostModel } from "../../store/hostModel.ts";
import { type AppState, type Connection, initialState } from "../../store/store.ts";
import { installFakeBridge } from "../../test/bridge.testing.ts";
import { AppProvider } from "../hooks.ts";
import { Sidebar } from "./Sidebar.tsx";

afterEach(() => {
  cleanup();
  restoreDismissed();
  standInBridge(null);
});

const lead = LEAD_SESSION.sessionId;

const record = {
  ...C1,
  sequence: 0,
  proposals: [],
  handovers: [],
  digests: [],
  notifications: new Map(),
  progress: new Map(),
  messages: [],
};

/** The sidebar on C1's Workspace with its Lead chosen; `local` replaces the Host's model. */
const mount = (local: HostModel = MODELS.local) => {
  installFakeBridge().answerOk("cache.get", []);

  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: HOSTS,
    hostModels: { ...MODELS, local },
    constellations: {
      local: { ...emptyConstellations, byId: new Map([[C1.constellation.id, record]]) },
    },
  }));

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  const navigation = createNavigation({ app: store, storage: null });

  navigation.store.setState({
    hostKey: "local",
    workspaceId: C1.constellation.workspaceId,
    sessionId: lead,
    pane: "session",
  });

  render(
    <AppProvider
      value={{ connection, navigation, commands: createCommandRegistry({ platform: "mac" }) }}
    >
      <TooltipProvider>
        <Sidebar />
      </TooltipProvider>
    </AppProvider>
  );

  return navigation;
};

/** The Lead's own row: the first row in its group. */
const leadRow = () => {
  const group = document.querySelector(`[data-testid="lead-group"][data-lead="${lead}"]`);

  if (!(group instanceof HTMLElement)) throw new Error("C1's Lead group is in the sidebar");

  const row = within(group).getAllByRole("button")[0];

  if (row === undefined) throw new Error("the Lead's group has its row");

  return row;
};

test("the Lead's row is current exactly when its session is on stage, in Orchestrate (LA-M2)", () => {
  const navigation = mount();

  forEveryCombination(
    {
      settings: [null, { section: "hosts", adding: false }],
      pane: ["session", "new-session"],
      shared: [null, { hostKey: "devbox", sessionId: SessionId.make("b4") }],
    } as const,
    (choice) => {
      act(() => navigation.store.setState(choice));
      const viewed = viewedOf(stageOf(navigation.current()));
      const onStage = viewed?.hostKey === "local" && viewed.sessionId === lead;

      expect(leadRow().getAttribute("aria-current") === "true").toBe(onStage);
    }
  );
});

test("a Lead in a Watch Turn reads Idle on its row, as a session row does (LA-M1)", () => {
  const sessions = new Map(MODELS.local.sessions);
  const entry = sessions.get(lead);

  if (entry === undefined) throw new Error("C1's Lead is in the model");

  sessions.set(lead, {
    ...entry,
    watchTurn: true,
    session: { ...entry.session, state: "working" },
  });
  mount({ ...MODELS.local, sessions });

  expect(leadRow().getAttribute("data-state")).toBe("idle");
});
