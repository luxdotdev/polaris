import "../../../test/dom.testing.ts";
import { type Capability, FileEntry, type WorkspaceId } from "@polaris/protocol";
import { dismissToast, Toaster } from "@polaris/ui";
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
import { drained } from "../../session/drain.testing.ts";
import { openings } from "../useOpenFolder.ts";
import { OpenFolderDialog } from "./OpenFolderDialog.tsx";

/** Every reply a test held, answered at teardown so no open is left waiting on it. */
const outstanding: Array<(result: Result<never>) => void> = [];

afterEach(() => {
  cleanup();
  openings.clear();

  for (const release of outstanding.splice(0))
    release({ ok: false, error: { code: "Cancelled", message: "test over" } });
  // Sonner replays toasts still active to the next Toaster.
  dismissToast();
  standInBridge(null);
  localStorage.removeItem("polaris.openFolder.recent.v1");
});

// SAFETY: a branded id in a test fixture.
const APP = "app" as WorkspaceId;

const CAPABILITIES: ReadonlyArray<Capability> = ["files.manage", "git.init"];

const host = (key: string, state: HostView["status"]["state"] = "connected"): HostView => {
  const base = hostView(key, state);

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

const APP_FOLDER = new FileEntry({
  name: "app",
  path: "/code/app",
  kind: "directory",
  size: 0,
  modifiedAt: "",
});

/** The dialog on Alpha, with `app` registered there but hidden: opening it dispatches a show. */
const mount = async (folders: ReadonlyArray<FileEntry> = []) => {
  const bridge = installFakeBridge();
  const held: Holds = { dispatch: [], pick: [], init: [] };

  const hold = (name: keyof Holds) => () =>
    new Promise<Result<never>>((resolve) => {
      // SAFETY: a held reply is released with the result the test names for that request.
      held[name].push(resolve as Held);
      outstanding.push(resolve);
    });

  bridge.answerOk("files.listDir", folders);
  bridge.answer("dispatch", hold("dispatch"));
  bridge.answer("dialog.pickFolder", hold("pick"));
  bridge.answer("git.init", hold("init"));
  bridge.answerOk("files.create", APP_FOLDER);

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
      <Toaster />
    </AppProvider>
  );

  const settle = async (run: () => void = () => undefined) => {
    await act(async () => {
      run();
      await drained();
    });
  };

  await settle();

  const field = () => {
    const input = screen.getByTestId("folder-path");

    if (!(input instanceof HTMLInputElement)) throw new Error("The path field isn't an input");

    return input;
  };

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

  return { screen, store, navigation, held, settle, field, type, release, shown };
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
    const finder = () => dialog.screen.getByTestId("folder-finder");

    expect(finder().getAttribute("data-disabled")).toBe("false");
    await dialog.settle(() => fireEvent.click(finder()));
    expect(dialog.held.pick).toHaveLength(1);
    expect(dialog.field().hasAttribute("disabled")).toBe(true);
    expect(finder().getAttribute("data-disabled")).toBe("true");
  });

  test("while an open is out, ⌘↑ and Tab leave the path alone", async () => {
    const dialog = await mount([APP_FOLDER]);

    const press = (key: string, metaKey = false) =>
      dialog.settle(() => fireEvent.keyDown(dialog.field(), { key, metaKey }));

    // With nothing out, Tab steps into the folder highlighted and ⌘↑ leaves it.
    await dialog.type("/code/ap");
    await press("Tab");
    expect(dialog.field().value).toBe("~/app/");
    await press("ArrowUp", true);
    expect(dialog.field().value).toBe("~/");

    await dialog.type("/code/ap");
    await press("Enter", true);
    expect(dialog.held.dispatch).toHaveLength(1);
    await press("ArrowUp", true);
    await press("Tab");
    expect(dialog.field().value).toBe("/code/ap");
  });

  test("a Host that stops being browsable mid-open frees the Host choice, and the open lands nowhere", async () => {
    const dialog = await mount();

    await dialog.type("/code/app/");
    await dialog.settle(() => fireEvent.click(dialog.screen.getByTestId("folder-open")));
    await dialog.settle(() =>
      dialog.store.setState({ hosts: [host("alpha", "reconnecting"), host("beta")] })
    );
    expect(dialog.screen.queryByTestId("folder-host-unavailable")).not.toBeNull();
    await dialog.settle(() => fireEvent.click(dialog.screen.getByText("Beta")));
    expect(dialog.field().getAttribute("aria-label")).toBe("Folder on Beta");

    await dialog.shown();
    expect(Overlay.$is("Folder")(dialog.navigation.store.getState().overlay)).toBe(true);
    expect(dialog.navigation.store.getState().workspaceId).not.toBe(APP);
  });

  test("an open out when the dialog unmounts lands nowhere", async () => {
    const dialog = await mount();

    await dialog.type("/code/app/");
    await dialog.settle(() => fireEvent.click(dialog.screen.getByTestId("folder-open")));
    dialog.screen.unmount();
    expect(openings.get().value).toBe("idle");
  });

  test("a folder made but refused by git init is still opened", async () => {
    const dialog = await mount();

    await dialog.type("/code/app");
    await dialog.settle(() => fireEvent.click(dialog.screen.getByTestId("folder-create")));
    await dialog.release("init", FAILED);
    expect(dialog.screen.queryByRole("alert")).toBeNull();
    // Sonner shows it on its own timer, set once the refusal has been handled.
    expect(await dialog.screen.findByText("No first commit yet")).not.toBeNull();
    expect(dialog.held.dispatch).toHaveLength(1);
    await dialog.shown();
    expect(dialog.navigation.store.getState().workspaceId).toBe(APP);
  });
});
