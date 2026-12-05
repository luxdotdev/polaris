import "../../../test/dom.testing.ts";
// The app loads its slots first; shell/commands.ts reaches them through a cycle.
import "../../../app/slots.tsx";
import { act, cleanup, render, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostModel, hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, initialState } from "../../../store/store.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { dismiss, restoreDismissed } from "../../needs-you/dismissed.ts";
import { buildInbox } from "../../needs-you/model/inbox.ts";
import { SessionList } from "./SessionList.tsx";

const page = () => within(document.body);

beforeEach(() => {
  installFakeBridge();
});

afterEach(() => {
  cleanup();
  standInBridge(null);
  restoreDismissed();
});

const model = hostModel([
  {
    id: "polaris",
    sessions: [
      { id: "broken", state: "failed" },
      { id: "quiet", state: "idle" },
    ],
  },
]);

const hosts = [hostView("local")];

const mount = () => {
  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts,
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
      <SessionList
        hostKey="local"
        model={model}
        entries={[...model.sessions.values()]}
        now={0}
        scope="w"
        empty="None in polaris"
      />
    </AppProvider>
  );
};

const stateOf = (title: string) =>
  page().getByText(title, { exact: true }).closest("[data-state]")?.getAttribute("data-state");

test("a Failed session dismissed from Needs you leaves that tier and its row goes calm (ENG-1159)", () => {
  mount();
  expect(page().queryByText(/^Needs you/)).not.toBeNull();
  expect(stateOf("broken")).toBe("failed");

  const { also } = buildInbox({ hosts, models: { local: model }, now: 0, answeredHere: new Set() });

  act(() => dismiss(also));

  expect(page().queryByText(/^Needs you/)).toBeNull();
  expect(stateOf("broken")).toBe("idle");
});
