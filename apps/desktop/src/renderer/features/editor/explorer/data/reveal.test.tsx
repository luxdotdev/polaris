import "../../../../test/dom.testing.ts";
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../../routes/commands.ts";
import { hostModel } from "../../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../../routes/navigation.ts";
import { AppProvider } from "../../../../shell/hooks.ts";
import { type AppState, type Connection, initialState } from "../../../../store/store.ts";
import { standInBridge } from "../../../bridge.ts";
import { revealInExplorer, useReveal } from "./reveal.ts";
import { explorerKey, explorerOf, patchExplorer, resetExplorers } from "./store.ts";

afterEach(() => {
  cleanup();
  standInBridge(null);
  resetExplorers();
});

test("revealing an outside tab leaves the explorer at its workspace without reading the path", () => {
  const store = createStore<AppState>(() => ({
    ...initialState,
    hostModels: { local: hostModel([{ id: "repo" }]) },
  }));

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  standInBridge({
    request: () => {
      throw new Error("An outside path must not be revealed");
    },
    subscribe: () => () => undefined,
    onAppEvent: () => () => undefined,
  });
  const key = explorerKey("local", "repo");
  patchExplorer(key, () => ({ focused: "/code/repo/README.md" }));
  revealInExplorer({ hostKey: "local", workspaceId: "repo", path: "/tmp/report.md" });

  const Reveal = () => {
    useReveal(key, "local", "/code/repo", explorerOf(key).reveal);

    return null;
  };

  render(
    <AppProvider
      value={{
        connection,
        navigation: createNavigation({ app: store, storage: null }),
        commands: createCommandRegistry({ platform: "mac" }),
      }}
    >
      <Reveal />
    </AppProvider>
  );
  expect(explorerOf(key)).toMatchObject({
    root: null,
    reveal: null,
    focused: "/code/repo/README.md",
  });
});
