import "../../../test/dom.testing.ts";
// Loaded first, as the app does: the session feature alone enters the shell's import cycle mid-way.
import "../../../app/slots.tsx";
import { constellationSummaryOf } from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostModel, hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, initialState } from "../../../store/store.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { c1Record, LEAD } from "../preview/graph.ts";
import { ConstellationOutput } from "./slots.tsx";

afterEach(() => {
  cleanup();
  standInBridge(null);
});

const HOST = "tab-hidden";

test("a session's Output has no Constellation tab until it starts one (ENG-1138)", async () => {
  installFakeBridge();
  const view = hostView(HOST);

  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [view],
    hostModels: { [HOST]: hostModel([{ id: "w1", sessions: [{ id: LEAD, state: "idle" }] }]) },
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
        <ConstellationOutput hostKey={HOST} sessionId={LEAD} />
      </TooltipProvider>
    </AppProvider>
  );

  expect(screen.queryByTestId("output-tab-constellation")).toBeNull();

  const record = c1Record();

  await act(async () => {
    store.setState({
      constellations: {
        [HOST]: {
          listed: new Map([
            [record.constellation.id, constellationSummaryOf(record.constellation)],
          ]),
          byId: new Map([[record.constellation.id, record]]),
        },
      },
    });
  });

  expect(screen.getByTestId("output-tab-constellation")).not.toBeNull();
});
