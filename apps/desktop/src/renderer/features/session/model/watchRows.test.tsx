import "../../../test/dom.testing.ts";
// The app loads its slots first; shell/commands.ts reaches them through a cycle.
import "../../../app/slots.tsx";
import { SessionId, WorkspaceId } from "@polaris/protocol";
import { cleanup, render, within } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import type { ReactElement } from "react";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostModel, hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { sessionStateLabel } from "../../../shell/copy.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, initialState } from "../../../store/store.ts";
import { AgentsHere as DataAgents } from "../../data/ui/sidebar/AgentsHere.tsx";
import { AgentsIn } from "../../editor/explorer/ui/AgentsIn.tsx";
import { AgentsHere as RequestAgents } from "../../requests/ui/sidebar/AgentsHere.tsx";
import { AgentsHere as TraceAgents } from "../../traces/ui/sidebar/AgentsHere.tsx";

afterEach(cleanup);

const base = hostModel([{ id: "w", sessions: [{ id: "a", state: "working" }] }]);

const entry = base.sessions.get("a");

if (entry === undefined) throw new Error("the fixture has session a");

/** Session a, Working in a Watch Turn: its row reads Idle (ADR 0124). */
const model = { ...base, sessions: new Map([["a", { ...entry, watchTurn: true }]]) };

const mount = (list: ReactElement) => {
  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [hostView("local")],
    hostModels: { local: model },
  }));

  render(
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
      {list}
    </AppProvider>
  );
};

const at = { hostKey: "local", sessionId: SessionId.make("a") };

const noLookups = { session: () => null, turn: () => null };

test.each<[string, () => ReactElement]>([
  [
    "Agents in a Workspace",
    () => <AgentsIn hostKey="local" workspaceId={WorkspaceId.make("w")} name="w" />,
  ],
  ["Data's agents", () => <DataAgents at={at} log={[]} lookups={noLookups} />],
  ["Traces' agents", () => <TraceAgents at={at} />],
  ["Requests' agents", () => <RequestAgents at={at} />],
])("%s read a Watch Turn's session Idle, as its sidebar row does (LA-M1)", (_, list) => {
  mount(list());

  const page = within(document.body);

  // The row's age carries its state's words for assistive tech.
  expect(page.queryByLabelText(sessionStateLabel.idle)).not.toBeNull();
  expect(page.queryByLabelText(sessionStateLabel.working)).toBeNull();
});
