import "../../../test/dom.testing.ts";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { useNav, AppProvider } from "../../../shell/hooks.ts";
import { type AppState, type Connection, initialState } from "../../../store/store.ts";
import { SettingsPage } from "./SettingsPage.tsx";

afterEach(cleanup);

const Shown = () => {
  const route = useNav((s) => s.settings);

  return route === null ? <p>closed</p> : <SettingsPage route={route} />;
};

const mount = () => {
  const store = createStore<AppState>(() => initialState);

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  const navigation = createNavigation({ app: store, storage: null });

  navigation.actions.openSettings("keyboard");
  render(
    <AppProvider
      value={{ connection, navigation, commands: createCommandRegistry({ platform: "mac" }) }}
    >
      <Shown />
    </AppProvider>
  );

  return () => navigation.store.getState().settings?.section ?? null;
};

const field = () => screen.getByRole("combobox", { name: "Search settings" });

const type = (value: string) => {
  field().focus();
  fireEvent.change(field(), { target: { value } });
};

const key = (name: string) =>
  fireEvent.keyDown(document.activeElement ?? document.body, { key: name });

const options = () => screen.getAllByRole("option");

test("typing replaces the sections with matches; ↓ and ↵ open one and keep the results", () => {
  const section = mount();

  type("density");
  expect(options()[0]?.textContent).toBe("AppearanceDensity");
  expect(screen.queryByRole("heading", { name: "Machines" })).toBeNull();

  type("permissions");
  expect(options().length).toBeGreaterThan(1);
  const second = options()[1];

  key("ArrowDown");
  expect(second?.getAttribute("aria-selected")).toBe("true");
  expect(field().getAttribute("aria-activedescendant")).toBe(second?.id ?? "");
  key("Enter");

  expect(second?.id).toBe(`settings-search-${section()}`);
  expect(options()[1]?.getAttribute("aria-current")).toBe("page");
});

test("esc clears the search first, then closes Settings", () => {
  const section = mount();

  type("vim");
  key("Escape");
  expect(section()).toBe("keyboard");
  expect(screen.getByRole("heading", { name: "Machines" })).toBeTruthy();

  key("Escape");
  expect(section()).toBeNull();
});

test("a search with no match says so, and ↵ stays on the page", () => {
  const section = mount();

  type("zebra");
  expect(screen.getByText("No settings match “zebra”")).toBeTruthy();
  key("Enter");
  expect(section()).toBe("keyboard");
});

test("the find chord focuses the field, but not while a shortcut is being recorded", () => {
  mount();
  const chord = { key: "f", metaKey: true, ctrlKey: true };

  const recorder = document.createElement("div");
  recorder.setAttribute("data-keybinding-recorder", "");
  document.body.append(recorder);
  fireEvent.keyDown(document.body, chord);
  expect(document.activeElement).not.toBe(field());

  recorder.remove();
  fireEvent.keyDown(document.body, chord);
  expect(document.activeElement).toBe(field());
});
