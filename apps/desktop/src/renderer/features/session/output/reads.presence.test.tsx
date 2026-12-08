import "../../../test/dom.testing.ts";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, jest, test } from "bun:test";
import { SessionId, TurnId } from "@polaris/protocol";
import type { PropsWithChildren } from "react";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostModel, hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, initialState } from "../../../store/store.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { useTurnDiff } from "../turnDiff.ts";
import { useGitFacts } from "./gitStatus.ts";

const hostKey = "output-reads-host";

const cwd = "/code/repo/packages/app";

const sessionId = SessionId.make("output-reads");

const turnId = TurnId.make("t1");

const span = { first: turnId, last: turnId };

const mountOutputReads = (missing: boolean) => {
  const models = (missing: boolean) => ({ [hostKey]: hostModel([{ id: "repo", missing }]) });

  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [hostView(hostKey)],
    hostModels: models(missing),
  }));

  const bridge = installFakeBridge();
  const notGit = { code: "GitError", message: "not a git repository" };
  bridge.refuse("git.diff", notGit);
  bridge.refuse("git.status", notGit);

  const value = {
    connection: {
      store,
      openSession: () => () => undefined,
      setDensity: () => undefined,
      setAppearance: () => undefined,
    },
    navigation: createNavigation({ app: store, storage: null }),
    commands: createCommandRegistry({ platform: "mac" }),
  };

  const Wrapper = ({ children }: PropsWithChildren) => (
    <AppProvider value={value}>{children}</AppProvider>
  );

  const { rerender } = renderHook(
    (tick) => {
      useTurnDiff(hostKey, cwd, sessionId, span, String(tick));
      useGitFacts(hostKey, cwd, tick);
    },
    { wrapper: Wrapper, initialProps: 0 }
  );

  return {
    bridge,
    rerender,
    setMissing: (missing: boolean) => store.setState({ hostModels: models(missing) }),
  };
};

afterEach(() => {
  cleanup();
  jest.useRealTimers();
  standInBridge(null);
});

test.each([
  ["after React cleanup", false],
  ["before React cleanup", true],
])("Output stops an armed Turn diff retry %s", async (_, firesBeforeCleanup) => {
  jest.useFakeTimers();
  const { bridge, setMissing } = mountOutputReads(false);
  await act(async () => {});
  expect(bridge.sent("git.diff")).toHaveLength(1);

  await act(async () => {
    jest.runOnlyPendingTimers();
  });
  expect(bridge.sent("git.diff")).toHaveLength(2);
  expect(jest.getTimerCount()).toBe(1);

  await act(async () => {
    setMissing(true);

    if (firesBeforeCleanup) jest.runOnlyPendingTimers();
  });
  await act(async () => {
    jest.runOnlyPendingTimers();
  });
  expect(bridge.sent("git.diff")).toHaveLength(2);

  await act(async () => setMissing(false));
  expect(bridge.sent("git.diff").map((call) => call.cwd)).toEqual([cwd, cwd, cwd]);
});

test("Output skips new Git reads while missing and reads again on recovery", async () => {
  jest.useFakeTimers();
  const { bridge, rerender, setMissing } = mountOutputReads(true);
  await act(async () => rerender(1));
  expect(bridge.methods()).toEqual([]);

  await act(async () => setMissing(false));
  expect(bridge.sent("git.diff").map((call) => call.cwd)).toEqual([cwd]);
  expect(bridge.sent("git.status").map((call) => call.cwd)).toEqual([cwd]);
});
