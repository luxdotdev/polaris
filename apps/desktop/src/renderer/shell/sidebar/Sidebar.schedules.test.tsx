import "../../test/dom.testing.ts";
// The app loads its slots first; shell/commands.ts reaches them through a cycle.
import "../../app/slots.tsx";
import { WorkspaceId } from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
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

const WEBAPP = WorkspaceId.make("webapp0");

/** The real sidebar on this Mac, which announces `schedules`, with one Workspace and no sessions. */
const mount = (count = 1) => {
  installFakeBridge().answerOk("cache.get", []);
  const local = hostView("local");

  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [{ ...local, status: { ...local.status, capabilities: ["schedules"] } }],
    hostModels: { local: hostModel(workspaces("webapp", count)) },
  }));

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  const navigation = createNavigation({
    app: store,
    storage: null,
    ensureWorkspace: () => Promise.resolve(WEBAPP),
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

  return { navigation };
};

/** The header's buttons, left to right, by name. */
const headerActions = () =>
  page()
    .getAllByRole("button")
    .map((b) => b.getAttribute("aria-label"))
    .filter((name) => name === "Schedules" || name === "New session");

test.each([
  ["a Workspace with no sessions yet", 1, "webapp0"],
  ["the empty state, a Host with no Workspace", 0, "No workspace yet"],
])("the clock sits left of '+' in %s", (_, count, title) => {
  mount(count);
  expect(page().getAllByText(title).length).toBeGreaterThan(0);
  expect(headerActions()).toEqual(["Schedules", "New session"]);
});

test("in the empty state the clock opens New schedule in the Workspace the Host settles on", async () => {
  const { navigation } = mount(0);

  fireEvent.click(page().getByRole("button", { name: "Schedules" }));
  expect(navigation.store.getState().pane).toBe("new-schedule");
  await act(() => Bun.sleep(0));
  expect(navigation.store.getState()).toMatchObject({
    pane: "new-schedule",
    hostKey: "local",
    workspaceId: WEBAPP,
  });
});
