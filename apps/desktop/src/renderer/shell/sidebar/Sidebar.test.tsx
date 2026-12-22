import "../../test/dom.testing.ts";
// The app loads its slots first; shell/commands.ts reaches them through a cycle.
import "../../app/slots.tsx";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, render, within } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import { restoreDismissed } from "../../features/needs-you/dismissed.ts";
import { standInBridge } from "../../features/bridge.ts";
import { createCommandRegistry } from "../../routes/commands.ts";
import { hostModel, hostView, workspaces } from "../../routes/fixtures.testing.ts";
import { createNavigation, disposeNavigations } from "../../routes/navigation.testing.ts";
import { type AppState, type Connection, initialState } from "../../store/store.ts";
import { installFakeBridge } from "../../test/bridge.testing.ts";
import { AppProvider } from "../hooks.ts";
import { Sidebar } from "./Sidebar.tsx";

afterEach(() => {
  restoreDismissed();
  cleanup();
  standInBridge(null);
  disposeNavigations();
});

const page = () => within(document.body);

/** The real sidebar with this Mac (two Workspaces) and "studio", which has none. */
const mount = () => {
  installFakeBridge().answerOk("cache.get", []);

  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [hostView("local"), hostView("studio")],
    hostModels: { local: hostModel(workspaces("local", 2)), studio: hostModel([]) },
  }));

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  const navigation = createNavigation({ app: store, storage: null });

  render(
    <AppProvider
      value={{ connection, navigation, commands: createCommandRegistry({ platform: "mac" }) }}
    >
      <TooltipProvider>
        <Sidebar />
      </TooltipProvider>
    </AppProvider>
  );

  return { navigation };
};

/** The header says Inbox exactly when the body is the inbox. */
const agree = () => {
  const header = page().queryByText("Inbox") !== null;
  const inbox = page().queryByTestId("needs-you-empty") !== null;

  expect({ header, inbox }).toEqual({ header: inbox, inbox: header });

  return header;
};

test("Needs you on a Host with no Workspace shows the inbox the header announces (16-3)", () => {
  const { navigation } = mount();

  act(() => navigation.actions.showSidebar("needs-you"));
  expect(agree()).toBe(true);

  act(() => navigation.actions.selectHost("studio"));
  expect(page().queryByText("None yet")).toBeNull();
  expect(agree()).toBe(true);

  act(() => navigation.actions.showSidebar("sessions"));
  expect(agree()).toBe(false);
  expect(page().queryByText("None yet")).not.toBeNull();
});
