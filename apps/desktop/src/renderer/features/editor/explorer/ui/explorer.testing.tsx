/** The Explorer rendered against a fake bridge, for the Changes tab's tests. */
import "../../../../test/dom.testing.ts";
import "../../../../app/slots.tsx";
import { act, render } from "@testing-library/react";
import { TooltipProvider } from "@polaris/ui";
import { type Capability, FileEntry, GitStatusEntry, type Workspace } from "@polaris/protocol";
import { createStore } from "zustand/vanilla";
import type { HostView, RequestOutput } from "../../../../../shared/api.ts";
import { createCommandRegistry } from "../../../../routes/commands.ts";
import { hostModel, hostView } from "../../../../routes/fixtures.testing.ts";
import { createNavigation } from "../../../../routes/navigation.ts";
import { AppProvider } from "../../../../shell/hooks.ts";
import { type AppState, initialState } from "../../../../store/store.ts";
import type { FakeBridge } from "../../../../test/bridge.testing.ts";
import { explorerKey } from "../data/store.ts";
import { Explorer } from "./Explorer.tsx";

export const HOST = "explorer-host";

export const model = hostModel([{ id: "repo" }]);

// SAFETY: the fixture model was built with exactly this Workspace.
export const workspace = [...model.workspaces.values()][0] as Workspace;

export const KEY = explorerKey(HOST, workspace.id);

export const dotGit = new FileEntry({
  name: ".git",
  path: `${workspace.path}/.git`,
  kind: "directory",
  size: 0,
  modifiedAt: "",
});

export const status: RequestOutput<"git.status"> = {
  branch: "main",
  head: "abc",
  ahead: 0,
  behind: 0,
  entries: [new GitStatusEntry({ path: "a.ts", origPath: null, index: " ", worktree: "M" })],
};

export const hostIn = (
  state: HostView["status"]["state"],
  capabilities: Capability[]
): HostView => {
  const host = hostView(HOST, state);

  return { ...host, status: { ...host.status, capabilities } };
};

export const mount = (capabilities: Capability[]) => {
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

export const repo = (bridge: FakeBridge) => {
  bridge.answerOk("files.stat", dotGit);
  bridge.answerOk("files.listDir", []);
  bridge.answerOk("git.status", status);
};
