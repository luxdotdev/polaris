import "../../../test/dom.testing.ts";
// The app loads its slots first; the data feature reaches them through a cycle.
import "../../../app/slots.tsx";
import { AgentSession, QueryLogEntry, TurnId } from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import { Commands } from "../../../commands.ts";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { createNavigation, disposeNavigations } from "../../../routes/navigation.testing.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, initialState } from "../../../store/store.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { DataLayer } from "../data/hooks.tsx";
import { fixtureDataApi } from "../preview/fixtureApi.ts";
import { DATA_AT, dataHost, dataHostModel } from "../preview/scene.ts";
import { WorkingStrip } from "./WorkingStrip.tsx";

afterEach(() => {
  cleanup();
  disposeNavigations();
  standInBridge(null);
});

const turnId = TurnId.make("turn-12");

const at = new Date().toISOString();

const reading = new QueryLogEntry({
  id: "q-now",
  checkout: "/ledger",
  source: { id: "src-app", name: "app" },
  sql: "select * from invoices",
  author: { kind: "agent", sessionId: DATA_AT.sessionId, turn: turnId },
  state: "running",
  at,
});

/** The fixture Host, its Working session on `turnId`. */
const working = () => {
  const model = dataHostModel();
  const entry = model.sessions.get(DATA_AT.sessionId)!;

  const session = new AgentSession({
    ...entry.session,
    currentUserTurn: { turnId, number: 12, startedAt: at },
  });

  return { ...model, sessions: new Map([[session.id, { ...entry, session }]]) };
};

test("the table strip's Stop names the Turn whose query it shows (ENG-1760)", async () => {
  const bridge = installFakeBridge();

  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [dataHost()],
    hostModels: { [DATA_AT.hostKey]: working() },
  }));

  const connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  const screen = render(
    <AppProvider
      value={{
        connection,
        navigation: createNavigation({ app: store, storage: null }),
        commands: createCommandRegistry({ platform: "mac" }),
      }}
    >
      <TooltipProvider>
        <DataLayer api={fixtureDataApi({ queryLog: [reading] })}>
          <WorkingStrip
            at={DATA_AT}
            hostKey={DATA_AT.hostKey}
            tab={{
              kind: "table",
              id: "invoices",
              sourceId: "app",
              table: "invoices",
              ref: { schema: "public", name: "invoices" },
            }}
          />
        </DataLayer>
      </TooltipProvider>
    </AppProvider>
  );

  fireEvent.click(await screen.findByTestId("data-working-stop"));

  expect(bridge.sent("dispatch").map(({ command }) => command)).toEqual([
    Commands.Interrupt({ sessionId: DATA_AT.sessionId, turnId }),
  ]);
});
