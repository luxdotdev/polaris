/** Pinning and ordering from the top bar and its All list (docs/adr/0152), on a fake bridge. */
import "../test/dom.testing.ts";
// The app loads its slots first; shell/commands.ts reaches them through a cycle.
import "../app/slots.tsx";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, expect, spyOn, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import type { HostView } from "../../shared/api.ts";
import { standInBridge } from "../features/bridge.ts";
import { createCommandRegistry } from "../routes/commands.ts";
import { hostModel, hostView } from "../routes/fixtures.testing.ts";
import { createNavigation, disposeNavigations } from "../routes/navigation.testing.ts";
import { type AppState, type Connection, initialState } from "../store/store.ts";
import { installFakeBridge } from "../test/bridge.testing.ts";
import { shellCommands } from "./commands.ts";
import { AppProvider } from "./hooks.ts";
import { forgetMoves } from "./moves.ts";
import { TopBar } from "./TopBar.tsx";

afterEach(() => {
  cleanup();
  forgetMoves();
  standInBridge(null);
  disposeNavigations();
});

const page = () => within(document.body);

const ordering = (key: string, state?: HostView["status"]["state"]): HostView => {
  const host = hostView(key, state);

  return { ...host, status: { ...host.status, capabilities: ["workspace.order"] } };
};

const mount = (studio = ordering("studio")) => {
  const bridge = installFakeBridge();

  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [ordering("local"), studio],
    hostModels: {
      local: hostModel([{ id: "dotfiles" }]),
      studio: hostModel([{ id: "webapp" }, { id: "kit", hidden: true }, { id: "docs" }]),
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

  const commandsSent = () => bridge.calls.map(([, input]) => JSON.stringify(input));

  return { navigation, store, commandsSent };
};

const openAll = async () => {
  await act(async () => {
    fireEvent.click(page().getByTestId("all-workspaces-trigger"));
  });

  return within(page().getByTestId("all-workspaces"));
};

const rows = () =>
  page()
    .queryAllByTestId("all-workspace")
    .map((row) => row.dataset["sortItem"]);

const chips = () =>
  [...document.querySelectorAll('nav [data-slot="chip"]')].map((chip) =>
    chip.getAttribute("title")?.split("\n")[0]?.replace("/code/", "")
  );

test("All counts and lists every Workspace, unpinned ones in their own place", async () => {
  mount();

  expect(page().getByTestId("all-workspaces-trigger").textContent).toBe("All4");
  await openAll();
  expect(rows()).toEqual(["webapp", "kit", "docs", "dotfiles"]);
});

test("a handle's ↓ moves its Workspace at once, and the Host is told what it goes before", async () => {
  const { commandsSent } = mount();
  const all = await openAll();

  await act(async () => {
    fireEvent.keyDown(all.getByRole("button", { name: "Move webapp" }), { key: "ArrowDown" });
  });

  expect(rows()).toEqual(["kit", "webapp", "docs", "dotfiles"]);
  expect(
    commandsSent().some((c) => c.includes("MoveWorkspace") && c.includes('"before":"docs"'))
  ).toBe(true);
});

test("a Host's handle moves the Host on this Mac, in the list and the bar", async () => {
  const { navigation, commandsSent } = mount();
  const all = await openAll();

  await act(async () => {
    fireEvent.keyDown(all.getByRole("button", { name: "Move local" }), { key: "ArrowUp" });
  });

  expect(navigation.store.getState().hostOrder).toEqual(["local", "studio"]);
  expect(chips()).toEqual(["dotfiles", "webapp", "docs"]);
  expect(commandsSent().some((c) => c.includes("Move"))).toBe(false);
});

test("a search finds by name, path or Host and has no handles; ↵ opens the first match", async () => {
  const { navigation } = mount();
  const all = await openAll();
  const field = all.getByRole("textbox", { name: "Find a workspace" });

  fireEvent.change(field, { target: { value: "studio k" } });
  expect(rows()).toEqual(["kit"]);
  expect(all.queryByRole("button", { name: /^Move/ })).toBeNull();

  await act(async () => {
    fireEvent.keyDown(field, { key: "Enter" });
  });

  expect(String(navigation.current().workspaceId)).toBe("kit");
  expect(page().queryByTestId("all-workspaces")).toBeNull();
  // Open now, so the unpinned one shows between the two it was put between.
  expect(chips()).toEqual(["webapp", "kit", "docs", "dotfiles"]);
});

test.each([
  ["unpinned", "Pin to top bar: kit", '"hidden":false'],
  ["pinned", "Unpin from top bar: docs", '"hidden":true'],
])("an %s row's pin sends the change to its Host", async (_, name, sent) => {
  const { commandsSent } = mount();
  const all = await openAll();

  await act(async () => {
    fireEvent.click(all.getByRole("button", { name }));
  });

  expect(commandsSent().some((c) => c.includes("SetWorkspaceHidden") && c.includes(sent))).toBe(
    true
  );
});

test.each([
  ["away", ordering("studio", "offline"), true],
  ["on an older Daemon", hostView("studio"), false],
])("a Host %s takes no order", async (_, studio, pinsOff) => {
  mount(studio);
  const all = await openAll();

  const off = (name: string) => all.getByRole("button", { name }).hasAttribute("disabled");

  expect(off("Move webapp")).toBe(true);
  expect(off("Unpin from top bar: webapp")).toBe(pinsOff);
  // The Hosts' own order is this Mac's.
  expect(off("Move studio")).toBe(false);
});

test("dragging a chip past its neighbour moves it, and doesn't open it", async () => {
  const { navigation, commandsSent } = mount();
  const left = (item: string | undefined) => (item === "docs" ? 100 : 0);

  const boxes = spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement
  ) {
    return new DOMRect(left(this.dataset["sortItem"]), 0, 90, 30);
  });

  try {
    const docs = document.querySelector<HTMLElement>(
      'nav [data-sort-item="docs"] [data-slot="chip"]'
    );

    if (docs === null) throw new Error("no docs chip");
    fireEvent.pointerDown(docs, { button: 0, clientX: 145 });
    fireEvent.pointerMove(window, { clientX: 20 });
    expect(page().queryByTestId("drop-line")).not.toBeNull();

    await act(async () => {
      fireEvent.pointerUp(window, { clientX: 20 });
      fireEvent.click(docs);
    });
  } finally {
    boxes.mockRestore();
  }

  expect(chips()).toEqual(["docs", "webapp", "dotfiles"]);
  expect(commandsSent().some((c) => c.includes("MoveWorkspace"))).toBe(true);
  expect(String(navigation.current().workspaceId)).toBe("webapp");
});
