import "../../../test/dom.testing.ts";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostModel, hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, initialState } from "../../../store/store.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { useFilesTick } from "./watch.ts";

const hostKey = "output-presence-host";

const descendant = "/code/repo/packages/app";

const neighbor = "/code/repo-other";

const OutputWatch = ({ cwd }: { readonly cwd: string }) => {
  useFilesTick(hostKey, cwd);

  return null;
};

afterEach(() => {
  cleanup();
  standInBridge(null);
});

test("Output skips both watches under a missing Workspace and resumes them when it returns", () => {
  const host = hostView(hostKey);
  const models = (missing: boolean) => ({ [hostKey]: hostModel([{ id: "repo", missing }]) });

  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [{ ...host, status: { ...host.status, capabilities: ["files.watch", "git.watch"] } }],
    hostModels: models(true),
  }));

  const bridge = installFakeBridge();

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
      <OutputWatch cwd={descendant} />
      <OutputWatch cwd={neighbor} />
    </AppProvider>
  );

  expect(bridge.feeds("files.watch").map((feed) => feed.input.root)).toEqual([neighbor]);
  expect(bridge.feeds("git.watch").map((feed) => feed.input.cwd)).toEqual([neighbor]);

  act(() => store.setState({ hostModels: models(false) }));
  expect(bridge.feeds("files.watch").map((feed) => feed.input.root)).toEqual([
    neighbor,
    descendant,
  ]);
  expect(bridge.feeds("git.watch").map((feed) => feed.input.cwd)).toEqual([neighbor, descendant]);
});
