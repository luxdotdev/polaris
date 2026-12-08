import "../../../../test/dom.testing.ts";
import "../../../../app/slots.tsx";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { type Capability, FileEntry, WorkspaceId } from "@polaris/protocol";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../../routes/commands.ts";
import { hostModel, hostView } from "../../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../../routes/navigation.ts";
import { AppProvider } from "../../../../shell/hooks.ts";
import { type AppState, initialState } from "../../../../store/store.ts";
import { installFakeBridge } from "../../../../test/bridge.testing.ts";
import { standInBridge } from "../../../bridge.ts";
import { useFilesTick } from "../../../session/index.ts";
import { resetExplorers } from "./store.ts";
import { useExplorer } from "./useExplorer.ts";

const hostKey = "workspace-presence-host";

const root = "/code/repo";

const capabilities: Capability[] = ["files.watch", "git.watch"];

const host = hostView(hostKey);

const ExplorerReads = () => {
  useExplorer(hostKey, WorkspaceId.make("repo"), root);
  useFilesTick(hostKey, root);

  return null;
};

afterEach(() => {
  cleanup();
  standInBridge(null);
  resetExplorers();
});

test("the Explorer skips a missing Workspace and discovers its repository when it returns", async () => {
  const models = (missing: boolean) => ({ [hostKey]: hostModel([{ id: "repo", missing }]) });

  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [{ ...host, status: { ...host.status, capabilities } }],
    hostModels: models(true),
  }));

  const bridge = installFakeBridge();
  bridge.refuse("files.stat", { code: "FileError", message: "absent" });
  bridge.answerOk("files.listDir", []);
  bridge.refuse("git.status", { code: "GitError", message: "not a repository" });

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
      <ExplorerReads />
    </AppProvider>
  );
  await act(async () => {});
  expect(bridge.methods()).toEqual([]);
  expect(bridge.feeds("files.watch")).toEqual([]);
  expect(bridge.feeds("git.watch")).toEqual([]);

  bridge.answerOk(
    "files.stat",
    new FileEntry({
      name: ".git",
      path: `${root}/.git`,
      kind: "directory",
      size: 0,
      modifiedAt: "",
    })
  );
  act(() => store.setState({ hostModels: models(false) }));
  await waitFor(() =>
    expect(bridge.sent("git.status")).toContainEqual({ hostKey, cwd: root, ignored: true })
  );
  expect(bridge.sent("files.listDir")).toContainEqual({ hostKey, path: root });
  expect(bridge.feeds("files.watch").map((feed) => feed.input)).toEqual([{ hostKey, root }]);
});
