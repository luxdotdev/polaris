import "../../../test/dom.testing.ts";
import { type Capability, FileEntry, type WorkspaceId } from "@polaris/protocol";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import type { HostView, IpcError, Result } from "../../../../shared/api.ts";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { hostModel, hostView } from "../../../routes/fixtures.testing.ts";
import { createNavigation, type Navigation } from "../../../routes/navigation.ts";
import { Overlay } from "../../../routes/stage.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, type Connection, initialState } from "../../../store/store.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { openings } from "../useOpenFolder.ts";
import { OpenFolderDialog } from "./OpenFolderDialog.tsx";

afterEach(() => {
  cleanup();
  openings.clear();
  standInBridge(null);
});

// SAFETY: a branded id in a test fixture.
const APP = "app" as WorkspaceId;

const CAPABILITIES: ReadonlyArray<Capability> = ["files.manage", "git.init"];

const host = (key: string): HostView => {
  const base = hostView(key);

  return {
    ...base,
    label: key === "alpha" ? "Alpha" : "Beta",
    kind: key === "alpha" ? "local" : "ssh",
    status: {
      ...base.status,
      capabilities: [...CAPABILITIES],
      // SAFETY: the dialog reads only the home directory from HostInfo.
      host: { homeDir: "/code" } as NonNullable<HostView["status"]["host"]>,
    },
  };
};

type Held = (result: Result<unknown>) => void;

interface Holds {
  readonly dispatch: Held[];
  readonly pick: Held[];
  readonly init: Held[];
}

/** The dialog on Alpha, with `app` registered there but hidden: opening it dispatches a show. */
const mount = async () => {
  const bridge = installFakeBridge();
  const held: Holds = { dispatch: [], pick: [], init: [] };

  const hold = (name: keyof Holds) => () =>
    new Promise<Result<never>>((resolve) => {
      // SAFETY: a held reply is released with the result the test names for that request.
      held[name].push(resolve as Held);
    });

  bridge.answerOk("files.listDir", []);
  bridge.answer("dispatch", hold("dispatch"));
  bridge.answer("dialog.pickFolder", hold("pick"));
  bridge.answer("git.init", hold("init"));
  bridge.answerOk(
    "files.create",
    new FileEntry({ name: "app", path: "/code/app", kind: "directory", size: 0, modifiedAt: "" })
  );

  const store = createStore<AppState>(() => ({
    ...initialState,
    hosts: [host("alpha"), host("beta")],
    hostModels: { alpha: hostModel([{ id: "app", hidden: true }]), beta: hostModel([]) },
  }));

  const connection: Connection = {
    store,
    openSession: () => () => undefined,
    setDensity: () => undefined,
    setAppearance: () => undefined,
  };

  const navigation: Navigation = createNavigation({ app: store, storage: null });

  act(() => navigation.actions.openFolder("alpha"));

  const screen = render(
    <AppProvider
      value={{ connection, navigation, commands: createCommandRegistry({ platform: "mac" }) }}
    >
      <OpenFolderDialog />
    </AppProvider>
  );

  const settle = async (run: () => void = () => undefined) => {
    await act(async () => {
      run();
      await Bun.sleep(5);
    });
  };

  await settle();

  const field = () => screen.getByTestId("folder-path");

  const type = (path: string) =>
    settle(() => fireEvent.change(field(), { target: { value: path } }));

  const release = (name: keyof Holds, result: Result<unknown>) =>
    settle(() => held[name].shift()?.(result));

  /** The Daemon shows `app`: the store hears it, as the host feed would say. */
  const shown = () =>
    settle(() => {
      held.dispatch.shift()?.({ ok: true, value: null });
      store.setState({
        hostModels: { ...store.getState().hostModels, alpha: hostModel([{ id: "app" }]) },
      });
    });

  return { screen, navigation, held, settle, field, type, release, shown };
};

const FAILED: Result<never> = {
  ok: false,
  error: { code: "Timeout", message: "No answer from Alpha" } satisfies IpcError,
};

describe("The ⌘O dialog's opens (07-8)", () => {
  test("while a folder opens, the Host can't change, so its Workspace is the one selected", async () => {
    const dialog = await mount();

    await dialog.type("/code/app/");
    await dialog.settle(() => fireEvent.click(dialog.screen.getByTestId("folder-open")));
    await dialog.settle(() => fireEvent.click(dialog.screen.getByText("Beta")));
    await dialog.settle(() => fireEvent.keyDown(dialog.field(), { key: "Tab", ctrlKey: true }));
    expect(dialog.field().getAttribute("aria-label")).toBe("Folder on Alpha");

    await dialog.shown();
    expect(Overlay.$is("Folder")(dialog.navigation.store.getState().overlay)).toBe(false);
    expect(dialog.navigation.store.getState().workspaceId).toBe(APP);
  });

  test("an open still in flight when the dialog closes selects nothing", async () => {
    const dialog = await mount();

    await dialog.type("/code/app/");
    await dialog.settle(() => fireEvent.click(dialog.screen.getByTestId("folder-open")));
    await dialog.settle(() => dialog.navigation.actions.closeFolder());
    await dialog.shown();
    expect(dialog.navigation.store.getState().workspaceId).not.toBe(APP);
  });

  test("a failure goes once the path is edited", async () => {
    const dialog = await mount();

    await dialog.type("/code/app/");
    await dialog.settle(() => fireEvent.click(dialog.screen.getByTestId("folder-open")));
    await dialog.release("dispatch", FAILED);
    expect(dialog.screen.queryByRole("alert")?.textContent).toContain("No answer from Alpha");
    await dialog.type("/code/other");
    expect(dialog.screen.queryByRole("alert")).toBeNull();
  });

  test("while the OS folder picker is up, the path field and rows wait", async () => {
    const dialog = await mount();

    await dialog.settle(() => fireEvent.click(dialog.screen.getByTestId("folder-finder")));
    expect(dialog.held.pick).toHaveLength(1);
    expect(dialog.field().hasAttribute("disabled")).toBe(true);
  });

  test("a folder made but refused by git init is still opened", async () => {
    const dialog = await mount();

    await dialog.type("/code/app");
    await dialog.settle(() => fireEvent.click(dialog.screen.getByTestId("folder-create")));
    await dialog.release("init", FAILED);
    expect(dialog.screen.queryByRole("alert")).toBeNull();
    expect(dialog.held.dispatch).toHaveLength(1);
    await dialog.shown();
    expect(dialog.navigation.store.getState().workspaceId).toBe(APP);
  });
});
