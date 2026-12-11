import "../test/dom.testing.ts";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../routes/commands.ts";
import { hostView } from "../routes/fixtures.testing.ts";
import { createNavigation } from "../routes/navigation.ts";
import { type AppState, initialState } from "../store/store.ts";
import { installFakeBridge } from "../test/bridge.testing.ts";
import { AppProvider } from "./hooks.ts";
import { OfflineIndicator } from "./HostState.tsx";

// Bound at call time: a top-level `screen` binds before dom.testing.ts gives a document.
const screen = { get: () => within(document.body) };

beforeEach(() => {
  installFakeBridge();
});

afterEach(cleanup);

const mount = () => {
  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [hostView("local"), hostView("studio", "offline")],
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
      <TooltipProvider>
        <OfflineIndicator />
      </TooltipProvider>
    </AppProvider>
  );

  const studio = (state: "connected" | "offline") =>
    act(() => store.setState({ hosts: [hostView("local"), hostView("studio", state)] }));

  return { studio };
};

test("a card open when every Host came back stays closed when they drop again (16-1)", () => {
  const { studio } = mount();

  fireEvent.click(screen.get().getByTestId("offline-indicator"));
  expect(screen.get().queryByTestId("offline-card")).not.toBeNull();

  studio("connected");
  expect(screen.get().queryByTestId("offline-indicator")).toBeNull();

  studio("offline");
  expect(screen.get().queryByTestId("offline-indicator")).not.toBeNull();
  expect(screen.get().queryByTestId("offline-card")).toBeNull();
});

test("a click opens the card for the keyboard and a second click closes it", () => {
  mount();
  const trigger = screen.get().getByTestId("offline-indicator");

  fireEvent.click(trigger);
  expect(screen.get().queryByTestId("offline-card")).not.toBeNull();
  fireEvent.click(trigger);
  expect(screen.get().queryByTestId("offline-card")).toBeNull();
});
