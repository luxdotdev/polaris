import "../../../../test/dom.testing.ts";
// The app loads its slots first; shell/commands.ts reaches them through a cycle.
import "../../../../app/slots.tsx";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../../routes/commands.ts";
import { hostModel, hostView, workspaces } from "../../../../routes/fixtures.testing.ts";
import { installKeyboard } from "../../../../routes/keyboard.ts";
import { createNavigation } from "../../../../routes/navigation.ts";
import { AppProvider, useNav, useShellActions } from "../../../../shell/hooks.ts";
import { type AppState, type Connection, initialState } from "../../../../store/store.ts";
import { MissionControl } from "../MissionControl.tsx";
import { Overlay } from "../../../../routes/stage.ts";

const screen = () => within(document.body);

let uninstall = () => {};

afterEach(() => {
  uninstall();
  cleanup();
});

const Slot = () => {
  const open = useNav((s) => Overlay.$is("Jump")(s.overlay));
  const actions = useShellActions();

  return <MissionControl open={open} onOpenChange={actions.setJumpOpen} />;
};

/** Mission Control as main.tsx wires it: the real navigation and the shell's capture-phase keys. */
const mount = () => {
  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [hostView("local")],
    hostModels: { local: hostModel(workspaces("local", 2)) },
  }));

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  const navigation = createNavigation({ app: store, storage: null });
  const commands = createCommandRegistry({ platform: "mac" });

  uninstall = installKeyboard({ actions: navigation.actions, registry: commands });
  navigation.actions.openJump();
  render(
    <AppProvider value={{ connection, navigation, commands }}>
      <TooltipProvider>
        <Slot />
      </TooltipProvider>
    </AppProvider>
  );

  return { isOpen: () => Overlay.$is("Jump")(navigation.store.getState().overlay) };
};

const escape = () =>
  act(() => void fireEvent.keyDown(screen().getByRole("combobox"), { key: "Escape" }));

test("Esc with a prefix chip backs out to the plain prompt; the next Esc closes the card", () => {
  const { isOpen } = mount();
  const field = screen().getByRole("combobox");

  const chip = () => screen().queryByTestId("mission-control-scope-chip");

  act(() => void fireEvent.change(field, { target: { value: "@" } }));
  expect(chip()).not.toBeNull();

  escape();
  expect(isOpen()).toBe(true);
  expect(chip()).toBeNull();

  escape();
  expect(isOpen()).toBe(false);
});
