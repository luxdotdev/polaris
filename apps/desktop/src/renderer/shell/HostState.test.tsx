import "../test/dom.testing.ts";
import { TooltipProvider } from "@polaris/ui";
import { act, cleanup, fireEvent, render, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import { standInBridge } from "../features/bridge.ts";
import { createCommandRegistry } from "../routes/commands.ts";
import { hostView } from "../routes/fixtures.testing.ts";
import { createNavigation, disposeNavigations } from "../routes/navigation.testing.ts";
import { type AppState, initialState } from "../store/store.ts";
import { installFakeBridge } from "../test/bridge.testing.ts";
import { AppProvider } from "./hooks.ts";
import { OfflineIndicator, resetOfflineCard } from "./HostState.tsx";

// Bound at call time: a top-level `screen` binds before dom.testing.ts gives a document.
const screen = { get: () => within(document.body) };

beforeEach(() => {
  installFakeBridge();
});

afterEach(() => {
  cleanup();
  // The window's one card outlives a test's render.
  resetOfflineCard();
  standInBridge(null);
  disposeNavigations();
});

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

test("a click opens the card on its first Retry, for the keyboard (16-1)", async () => {
  mount();
  fireEvent.click(screen.get().getByTestId("offline-indicator"));

  const first = () => screen.get().getAllByRole("button", { name: "Retry" })[0];

  // Compared as a boolean: a failing element diff prints the whole React tree.
  await waitFor(() => expect(document.activeElement === first()).toBe(true));
});

test("the open card's one-second clock stops when the Hosts come back (16-1)", () => {
  const real = { set: globalThis.setInterval, clear: globalThis.clearInterval };
  const ticking = new Set<unknown>();

  // SAFETY: both stand-ins forward to the real timers with the same arguments.
  globalThis.setInterval = ((run: TimerHandler, ms?: number, ...rest: Array<unknown>) => {
    const handle = real.set(run, ms, ...rest);

    if (ms === 1000) ticking.add(handle);

    return handle;
  }) as typeof setInterval;
  // SAFETY: as above, a stand-in that forwards to the real clearInterval.
  globalThis.clearInterval = ((handle?: ReturnType<typeof setInterval>) => {
    ticking.delete(handle);
    real.clear(handle);
  }) as typeof clearInterval;

  try {
    const { studio } = mount();

    fireEvent.click(screen.get().getByTestId("offline-indicator"));
    expect(ticking.size).toBe(1);

    studio("connected");
    expect(ticking.size).toBe(0);
  } finally {
    globalThis.setInterval = real.set;
    globalThis.clearInterval = real.clear;
  }
});
