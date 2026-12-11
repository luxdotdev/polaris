import "../../../../test/dom.testing.ts";
import "../../../../app/slots.tsx";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { TooltipProvider } from "@polaris/ui";
import { afterEach, describe, expect, test } from "bun:test";
import { type Capability, FileEntry, GitStatusEntry, type Workspace } from "@polaris/protocol";
import { createStore } from "zustand/vanilla";
import type { HostView, RequestOutput } from "../../../../../shared/api.ts";
import { createCommandRegistry } from "../../../../routes/commands.ts";
import { hostModel, hostView } from "../../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../../routes/navigation.ts";
import { AppProvider } from "../../../../shell/hooks.ts";
import { type AppState, initialState } from "../../../../store/store.ts";
import { type FakeBridge, installFakeBridge } from "../../../../test/bridge.testing.ts";
import { standInBridge } from "../../../bridge.ts";
import { forgetToplevels } from "../data/fetch.ts";
import { explorerKey, patchExplorer, resetExplorers } from "../data/store.ts";
import { Explorer } from "./Explorer.tsx";

const HOST = "explorer-host";

const model = hostModel([{ id: "repo" }]);

// SAFETY: the fixture model was built with exactly this Workspace.
const workspace = [...model.workspaces.values()][0] as Workspace;

const KEY = explorerKey(HOST, workspace.id);

const dotGit = new FileEntry({
  name: ".git",
  path: `${workspace.path}/.git`,
  kind: "directory",
  size: 0,
  modifiedAt: "",
});

const status: RequestOutput<"git.status"> = {
  branch: "main",
  head: "abc",
  ahead: 0,
  behind: 0,
  entries: [new GitStatusEntry({ path: "a.ts", origPath: null, index: " ", worktree: "M" })],
};

const hostIn = (state: HostView["status"]["state"], capabilities: Capability[]): HostView => {
  const host = hostView(HOST, state);

  return { ...host, status: { ...host.status, capabilities } };
};

const mount = (capabilities: Capability[]) => {
  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [hostIn("connected", capabilities)],
    hostModels: { [HOST]: model },
  }));

  const ui = (host: HostView) => (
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
        <Explorer host={host} workspace={workspace} />
      </TooltipProvider>
    </AppProvider>
  );

  const view = render(ui(hostIn("connected", capabilities)));

  return {
    view,
    host: (state: HostView["status"]["state"]) =>
      act(() => {
        store.setState({ hosts: [hostIn(state, capabilities)] });
        view.rerender(ui(hostIn(state, capabilities)));
      }),
  };
};

const repo = (bridge: FakeBridge) => {
  bridge.answerOk("files.stat", dotGit);
  bridge.answerOk("files.listDir", []);
  bridge.answerOk("git.status", status);
};

afterEach(() => {
  cleanup();
  standInBridge(null);
  resetExplorers();
  forgetToplevels();
});

describe("the Changes tab's body (04-6)", () => {
  test("the commit panel stays, dimmed, while the Host reconnects", async () => {
    repo(installFakeBridge());
    patchExplorer(KEY, () => ({ view: "changes" }));
    const explorer = mount(["git.write"]);

    await waitFor(() => expect(explorer.view.queryByTestId("git-panel")).not.toBeNull());
    explorer.host("reconnecting");

    expect(explorer.view.queryByTestId("git-panel")).not.toBeNull();
    expect(explorer.view.queryByTestId("changes-list")).toBeNull();
  });

  test("before git's facts are read, the tab says so rather than showing nothing", async () => {
    const bridge = installFakeBridge();
    bridge.answerOk("files.listDir", []);
    bridge.answer("files.stat", () => new Promise(() => undefined));
    patchExplorer(KEY, () => ({ view: "changes" }));
    const explorer = mount(["git.write"]);

    await act(async () => {});

    expect(explorer.view.getByTestId("changes-empty").textContent).toBe("Reading changes…");
  });

  test("a repository whose status couldn't be read is never called 'not a git repository'", async () => {
    const bridge = installFakeBridge();
    bridge.answerOk("files.stat", dotGit);
    bridge.answerOk("files.listDir", []);
    bridge.refuse("git.status", { code: "GitError", message: "index.lock exists" });
    patchExplorer(KEY, () => ({ view: "changes" }));
    const explorer = mount([]);

    await waitFor(() =>
      expect(explorer.view.getByTestId("changes-empty").textContent).toContain("index.lock exists")
    );
    expect(explorer.view.getByTestId("changes-empty").textContent).not.toContain("isn't a git");
  });

  test("the Changes badge counts what the commit panel lists", async () => {
    const bridge = installFakeBridge();
    bridge.answerOk("files.stat", dotGit);
    bridge.answerOk("files.listDir", []);
    bridge.answerOk("git.status", {
      ...status,
      entries: [
        new GitStatusEntry({ path: "a.ts", origPath: null, index: "M", worktree: "M" }),
        new GitStatusEntry({ path: "b.ts", origPath: null, index: "?", worktree: "?" }),
      ],
    });
    patchExplorer(KEY, () => ({ view: "changes" }));
    const explorer = mount(["git.write"]);

    await waitFor(() => expect(explorer.view.queryByTestId("git-panel")).not.toBeNull());

    const listed = new Set(
      [
        ...explorer.view.queryAllByTestId("staged-row"),
        ...explorer.view.queryAllByTestId("unstaged-row"),
      ].map((row) => row.getAttribute("data-path"))
    );

    expect(explorer.view.getByRole("radio", { name: /^Changes/ }).textContent).toBe(
      `Changes${listed.size}`
    );
  });
});
