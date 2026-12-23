import "../test/dom.testing.ts";
// The app loads its slots first; shell/commands.ts reaches them through a cycle.
import "../app/slots.tsx";
import { SessionId, WorkspaceId } from "@polaris/protocol";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import { dismiss, restoreDismissed } from "../features/needs-you/dismissed.ts";
import { inboxKey } from "../features/needs-you/index.ts";
import { createCommandRegistry } from "../routes/commands.ts";
import { hostModel, hostView, workspaces } from "../routes/fixtures.testing.ts";
import { createNavigation, disposeNavigations } from "../routes/navigation.testing.ts";
import { shortcutLabel } from "../routes/topBar.ts";
import { type AppState, type Connection, initialState } from "../store/store.ts";
import { shellCommands } from "./commands.ts";
import { AppProvider } from "./hooks.ts";
import { TopBar } from "./TopBar.tsx";

afterEach(() => {
  cleanup();
  // A test that dismisses must not leave later ones calm.
  restoreDismissed();
  disposeNavigations();
});

const page = () => within(document.body);

/** The real top bar on a remote Host ("studio") and this Mac, two Workspaces each. */
const mount = (local = workspaces("local", 2)) => {
  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [hostView("local"), hostView("studio")],
    hostModels: {
      local: hostModel(local),
      studio: hostModel(workspaces("studio", 2)),
    },
  }));

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  const navigation = createNavigation({ app: store, storage: null });
  const commands = createCommandRegistry({ platform: "mac" });

  commands.register(shellCommands({ connection, navigation, dark: () => false }));
  render(
    <AppProvider value={{ connection, navigation, commands }}>
      <TooltipProvider>
        <TopBar />
      </TooltipProvider>
    </AppProvider>
  );

  return { navigation, store };
};

/** Each Workspace chip's name and its ⌃N, in bar order (Host names are `data-host` buttons). */
const chipText = () =>
  [
    ...page()
      .getByRole("navigation", { name: "Workspaces" })
      .querySelectorAll("button:not([data-host])"),
  ].flatMap((button) => {
    const text = button.textContent ?? "";

    return /local\d|studio\d/.test(text) ? [text] : [];
  });

test("clicking a Host's name collapses its chips and shifts ⌃N onto the visible ones", () => {
  const { navigation } = mount();
  const studio = page().getByRole("button", { expanded: true, name: /studio/ });

  act(() =>
    navigation.actions.selectWorkspace({
      hostKey: "local",
      workspaceId: WorkspaceId.make("local1"),
    })
  );

  expect(chipText()).toEqual([
    `studio0${shortcutLabel(0)}`,
    `studio1${shortcutLabel(1)}`,
    `local0${shortcutLabel(2)}`,
    `local1${shortcutLabel(3)}`,
  ]);

  act(() => {
    fireEvent.click(studio);
  });

  expect(studio.getAttribute("aria-expanded")).toBe("false");
  expect(chipText()).toEqual([`local0${shortcutLabel(0)}`, `local1${shortcutLabel(1)}`]);
  // The collapsed name still counts its Workspaces.
  expect(page().getByTestId("collapsed-studio").textContent).toBe("2");

  act(() => navigation.actions.selectShortcut(0));
  expect(String(navigation.current().workspaceId)).toBe("local0");

  act(() => {
    fireEvent.click(studio);
  });
  expect(chipText()).toHaveLength(4);
});

test("a collapsed Host keeps the open chip, without a ⌃N", () => {
  const { navigation } = mount();

  act(() =>
    navigation.actions.selectWorkspace({
      hostKey: "studio",
      workspaceId: WorkspaceId.make("studio1"),
    })
  );
  act(() => {
    fireEvent.click(page().getByRole("button", { expanded: true, name: /studio/ }));
  });

  expect(chipText()).toEqual(["studio1", `local0${shortcutLabel(0)}`, `local1${shortcutLabel(1)}`]);
});

test("a Workspace whose folder is gone says so on its chip and in its menu", async () => {
  mount([{ id: "local0" }, { id: "gone", missing: true }]);
  const chip = page().getByText("gone").closest("button")!;

  expect(chip.textContent).toContain("folder not found");
  expect(chip.getAttribute("title")).toBe("/code/gone\nFolder not found · background work paused");

  await act(async () => {
    fireEvent.contextMenu(chip);
  });
  const menu = page().getByTestId("workspace-context-menu");

  expect(menu.textContent).toContain("Folder not found · background work paused");
  expect(
    within(menu)
      .getByRole("menuitem", { name: /New session/ })
      .getAttribute("aria-disabled")
  ).toBe("true");
  expect(within(menu).getByRole("menuitem", { name: /Unpin/ }).getAttribute("aria-disabled")).toBe(
    null
  );
});

test("a collapsed Host that needs attention shows its chips again, with their ⌃N (16-2)", () => {
  const { navigation, store } = mount();

  act(() => {
    fireEvent.click(page().getByRole("button", { expanded: true, name: /studio/ }));
  });
  act(() => store.setState({ hosts: [hostView("local"), hostView("studio", "needs-attention")] }));

  expect(chipText()).toEqual([
    `studio0${shortcutLabel(0)}`,
    `studio1${shortcutLabel(1)}`,
    `local0${shortcutLabel(2)}`,
    `local1${shortcutLabel(3)}`,
  ]);
  act(() => navigation.actions.selectShortcut(1));
  expect(String(navigation.current().workspaceId)).toBe("studio1");

  // Connected again, the Host is collapsed as the user left it, keeping the open chip.
  act(() => store.setState({ hosts: [hostView("local"), hostView("studio")] }));
  expect(chipText()).toEqual(["studio1", `local0${shortcutLabel(0)}`, `local1${shortcutLabel(1)}`]);
});

test("the chips of a Host that needs attention are dimmed, as an unreachable one's are (16-2)", () => {
  const { store } = mount();

  act(() => store.setState({ hosts: [hostView("local"), hostView("studio", "needs-attention")] }));

  const chip = page().getByText("studio0").closest("button");

  expect(chip?.className).toContain("opacity-(--opacity-dimmed)");
});

test("a collapsed Host with only a peeking unpinned Workspace shows that chip, never a fold of 0 (LA-H3)", () => {
  const { navigation } = mount([
    { id: "local9", hidden: true, sessions: [{ id: "s", state: "needs-you" }] },
  ]);

  act(() => navigation.store.setState({ collapsedHosts: ["local"] }));

  expect(page().queryByTestId("collapsed-local")).toBeNull();
  expect(chipText().some((text) => text.startsWith("local9"))).toBe(true);
});

test("a Failed session dismissed here leaves its chip calm, as its row is (LA-M1)", () => {
  const { store } = mount([{ id: "local0", sessions: [{ id: "f", state: "failed" }] }]);
  const entry = store.getState().hostModels.local?.sessions.get(SessionId.make("f"));

  if (entry === undefined) throw new Error("fixture has no session");
  const bar = () => page().getByRole("navigation", { name: "Workspaces" });

  expect(bar().querySelector('[data-state="failed"]')).not.toBeNull();
  act(() =>
    dismiss([
      {
        key: inboxKey("local", entry.session.id),
        entry,
        kind: "failed",
        hostKey: "local",
        hostLabel: "local",
        workspace: "local0",
        branch: null,
      },
    ])
  );

  expect(bar().querySelector('[data-state="failed"]')).toBeNull();
});
