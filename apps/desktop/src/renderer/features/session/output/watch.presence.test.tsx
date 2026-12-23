import "../../../test/dom.testing.ts";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, jest, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostModel, hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, initialState } from "../../../store/store.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { filesTick, SETTLE_MS, useFilesTick } from "./watch.ts";
import { backToRealTimers } from "../timers.testing.ts";

const workspace = "/code/repo";

const hostKey = "output-presence-host";

const descendant = "/code/repo/packages/app";

const neighbor = "/code/repo-other";

const OutputWatch = ({ hostKey, cwd }: { readonly hostKey: string; readonly cwd: string }) => {
  useFilesTick(hostKey, cwd);

  return null;
};

afterEach(() => {
  cleanup();
  // A watch let go of lingers a moment before it closes: this runs that too.
  backToRealTimers();
  standInBridge(null);
});

const mountOutput = (hostKey: string, missing: boolean, cwds: ReadonlyArray<string>) => {
  const host = hostView(hostKey);
  const models = (missing: boolean) => ({ [hostKey]: hostModel([{ id: "repo", missing }]) });

  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [{ ...host, status: { ...host.status, capabilities: ["files.watch", "git.watch"] } }],
    hostModels: models(missing),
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
      {cwds.map((cwd) => (
        <OutputWatch key={cwd} hostKey={hostKey} cwd={cwd} />
      ))}
    </AppProvider>
  );

  return {
    bridge,
    setMissing: (missing: boolean) => store.setState({ hostModels: models(missing) }),
  };
};

test("Output skips both watches under a missing Workspace and resumes them when it returns", () => {
  const { bridge, setMissing } = mountOutput(hostKey, true, [descendant, neighbor]);

  expect(bridge.feeds("files.watch").map((feed) => feed.input.root)).toEqual([neighbor]);
  expect(bridge.feeds("git.watch").map((feed) => feed.input.cwd)).toEqual([neighbor]);

  act(() => setMissing(false));
  expect(bridge.feeds("files.watch").map((feed) => feed.input.root)).toEqual([
    neighbor,
    descendant,
  ]);
  expect(bridge.feeds("git.watch").map((feed) => feed.input.cwd)).toEqual([neighbor, descendant]);
});

test("marking a live Workspace missing closes both feeds and cancels queued ticks", async () => {
  jest.useFakeTimers();
  const liveHost = "output-presence-live-host";
  const { bridge, setMissing } = mountOutput(liveHost, false, [workspace, descendant, neighbor]);
  const before = [workspace, descendant].map((cwd) => filesTick(liveHost, cwd));
  const fileFeeds = bridge.feeds("files.watch").filter((feed) => feed.input.root !== neighbor);
  const gitFeeds = bridge.feeds("git.watch").filter((feed) => feed.input.cwd !== neighbor);
  expect(fileFeeds.map((feed) => feed.input.root)).toEqual([workspace, descendant]);
  expect(gitFeeds.map((feed) => feed.input.cwd)).toEqual([workspace, descendant]);

  let closedAtMark = false;
  await act(async () => {
    for (const feed of gitFeeds) feed.listener.items([null]);
    setMissing(true);
    closedAtMark = [...fileFeeds, ...gitFeeds].every((feed) => feed.closed());

    for (const feed of fileFeeds) {
      feed.listener.items([[{ path: `${feed.input.root}/file.ts`, kind: "modified" }]]);
    }

    jest.advanceTimersByTime(SETTLE_MS + 30);
  });

  expect([workspace, descendant].map((cwd) => filesTick(liveHost, cwd))).toEqual(before);
  expect(closedAtMark).toBe(true);
  expect(
    bridge
      .feeds("files.watch")
      .filter((feed) => !feed.closed())
      .map((feed) => feed.input.root)
  ).toEqual([neighbor]);

  act(() => setMissing(false));
  expect(
    bridge
      .feeds("files.watch")
      .filter((feed) => !feed.closed())
      .map((feed) => feed.input.root)
  ).toEqual([neighbor, workspace, descendant]);
  expect(
    bridge
      .feeds("git.watch")
      .filter((feed) => !feed.closed())
      .map((feed) => feed.input.cwd)
  ).toEqual([neighbor, workspace, descendant]);
});
