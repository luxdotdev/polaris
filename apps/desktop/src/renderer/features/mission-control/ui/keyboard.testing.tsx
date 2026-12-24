/** Mission Control as the shell opens it, driven only by keys, for the end-to-end tests. */
import "../../../test/dom.testing.ts";
// The app loads its slots first; shell/commands.ts reaches them through a cycle.
import "../../../app/slots.tsx";
import { TooltipProvider } from "@polaris/ui";
import { act, fireEvent, render, within } from "@testing-library/react";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostView } from "../../../routes/fixtures.testing.ts";
import { installKeyboard } from "../../../routes/keyboard.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { Overlay } from "../../../routes/stage.ts";
import { AppProvider, useNav, useShellActions } from "../../../shell/hooks.ts";
import { type AppState, type Connection, initialState } from "../../../store/store.ts";
import { MissionControl } from "./MissionControl.tsx";

const Slot = () => {
  const open = useNav((s) => Overlay.$is("Jump")(s.overlay));
  const actions = useShellActions();

  return <MissionControl open={open} onOpenChange={actions.setJumpOpen} />;
};

export const mountMissionControl = (state: Partial<AppState>) => {
  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [hostView("local")],
    ...state,
  }));

  /** The session feeds open now, as `openSession` counts them. */
  const feeds: Array<string> = [];

  const connection: Connection = {
    store,
    openSession: (_, sessionId) => {
      feeds.push(sessionId);

      return () => void feeds.splice(feeds.indexOf(sessionId), 1);
    },
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  const navigation = createNavigation({ app: store, storage: null });
  const commands = createCommandRegistry({ platform: "mac" });
  const uninstall = installKeyboard({ actions: navigation.actions, registry: commands });

  navigation.actions.openJump();
  render(
    <AppProvider value={{ connection, navigation, commands }}>
      <TooltipProvider>
        <Slot />
      </TooltipProvider>
    </AppProvider>
  );

  const screen = within(document.body);
  const field = () => screen.getByRole<HTMLInputElement>("combobox");

  return {
    screen,
    store,
    navigation,
    feeds,
    uninstall,
    field,
    isOpen: () => Overlay.$is("Jump")(navigation.store.getState().overlay),
    press: (key: string, init: { readonly shiftKey?: boolean } = {}) =>
      act(() => void fireEvent.keyDown(field(), { key, ...init })),
    type: (value: string) => act(() => void fireEvent.change(field(), { target: { value } })),
    headings: () => screen.queryAllByRole("group").map((g) => g.getAttribute("aria-label")),
    focused: () => {
      const id = field().getAttribute("aria-activedescendant");

      return id === null ? null : (document.getElementById(id)?.textContent ?? null);
    },
  };
};
