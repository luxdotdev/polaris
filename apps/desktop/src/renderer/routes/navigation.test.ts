import { afterEach, describe, expect, jest, test } from "bun:test";
import { SessionId, WorkspaceId } from "@polaris/protocol";
import { createStore } from "zustand/vanilla";
import { backToRealTimers } from "../features/session/timers.testing.ts";
import { type AppState, initialState } from "../store/store.ts";
import { hostModel, hostView, workspaces } from "./fixtures.testing.ts";
import { handleOverlayEscape } from "./keyboard.ts";
import { loadNav } from "./navigation.ts";
import { createNavigation, disposeNavigations, settle } from "./navigation.testing.ts";
import { NO_OVERLAY, Overlay } from "./stage.ts";

const memoryStorage = () => {
  const items = new Map<string, string>();

  const storage: Storage = {
    get length() {
      return items.size;
    },
    clear: () => items.clear(),
    getItem: (k) => items.get(k) ?? null,
    key: (i) => [...items.keys()][i] ?? null,
    removeItem: (k) => void items.delete(k),
    setItem: (k, v) => void items.set(k, v),
  };

  return storage;
};

const withData = (counts: Readonly<Record<string, number>>) => {
  const app = createStore<AppState>(() => initialState);

  app.setState({
    hosts: Object.keys(counts).map((k) => hostView(k)),
    hostModels: Object.fromEntries(
      Object.entries(counts).map(([k, n]) => [k, hostModel(workspaces(k, n))])
    ),
  });

  return app;
};

// No animation frames under bun test; the switch timer only needs the function to exist.
globalThis.requestAnimationFrame ??= () => 0;

afterEach(() => {
  disposeNavigations();
  backToRealTimers();
});

/** The page is saved this long after a change. */
const SAVE_DELAY_MS = 300;

describe("navigation", () => {
  test("opening a shared session keeps your Workspace; choosing a Workspace closes it", () => {
    const app = withData({ local: 2 });
    const nav = createNavigation({ app, storage: null });

    app.setState({ sharedHosts: [{ ...hostView("shared:lucas"), shared: true }] });
    nav.actions.selectWorkspace({ hostKey: "local", workspaceId: WorkspaceId.make("local1") });
    nav.actions.selectSession({ hostKey: "shared:lucas", sessionId: SessionId.make("theirs") });

    expect([nav.current().hostKey, nav.current().workspaceId]).toEqual(["local", "local1"]);
    expect(nav.current().shared?.sessionId).toBe(SessionId.make("theirs"));

    nav.actions.selectWorkspace({ hostKey: "local", workspaceId: WorkspaceId.make("local0") });
    expect(nav.current().shared).toBeNull();
  });

  test("⌃N picks chips however many Workspaces there are, in the Hosts' order, which is kept", () => {
    jest.useFakeTimers();
    const storage = memoryStorage();
    const app = withData({ local: 6, studio: 9 });
    const nav = createNavigation({ app, storage });

    nav.actions.selectShortcut(1);
    expect(String(nav.current().workspaceId)).toBe("studio1");

    nav.actions.orderHosts(["local", "studio"]);
    nav.actions.selectShortcut(1);
    expect(String(nav.current().workspaceId)).toBe("local1");
    nav.actions.selectShortcut(9);
    expect(String(nav.current().workspaceId)).toBe("studio3");

    jest.advanceTimersByTime(SAVE_DELAY_MS);
    expect(loadNav(storage).hostOrder).toEqual(["local", "studio"]);
  });

  test("⌃N in the Workspace bar picks the Nth chip across Hosts", () => {
    const nav = createNavigation({ app: withData({ local: 2, studio: 2 }), storage: null });

    nav.actions.selectShortcut(2);
    expect([nav.current().hostKey, nav.current().workspaceId]).toEqual(["local", "local0"]);
  });

  test("collapsing a Host shifts ⌃N onto the visible chips, and survives a relaunch", () => {
    jest.useFakeTimers();
    const storage = memoryStorage();
    const nav = createNavigation({ app: withData({ local: 2, studio: 2 }), storage });

    nav.actions.toggleHostCollapsed("studio");
    nav.actions.selectShortcut(0);
    expect([nav.current().hostKey, nav.current().workspaceId]).toEqual(["local", "local0"]);

    jest.advanceTimersByTime(SAVE_DELAY_MS);
    expect(loadNav(storage).collapsedHosts).toEqual(["studio"]);

    nav.actions.toggleHostCollapsed("studio");
    nav.actions.selectShortcut(0);
    expect([nav.current().hostKey, nav.current().workspaceId]).toEqual(["studio", "studio0"]);
  });

  test("the selection survives a relaunch through storage", () => {
    jest.useFakeTimers();
    const storage = memoryStorage();
    const nav = createNavigation({ app: withData({ local: 3 }), storage });

    nav.actions.selectShortcut(2);
    nav.actions.showSidebar("needs-you");
    nav.actions.setSessionSort("newest");
    jest.advanceTimersByTime(SAVE_DELAY_MS);

    const reloaded = loadNav(storage);

    expect([String(reloaded.workspaceId), reloaded.sidebar, reloaded.sessionSort]).toEqual([
      "local2",
      "needs-you",
      "newest",
    ]);
    expect(loadNav(null).workspaceId).toBeNull();
  });

  test.each(["data", "traces"] as const)(
    "%s stays open across a Workspace switch and a relaunch",
    (mode) => {
      jest.useFakeTimers();
      const storage = memoryStorage();
      const nav = createNavigation({ app: withData({ local: 3 }), storage });

      nav.actions.setMode(mode);
      nav.actions.selectShortcut(2);
      expect(nav.current().mode).toBe(mode);
      jest.advanceTimersByTime(SAVE_DELAY_MS);
      expect(loadNav(storage).mode).toBe(mode);
    }
  );

  test("the resolved selection is the same object until it changes", () => {
    const nav = createNavigation({ app: withData({ local: 2 }), storage: null });
    const first = nav.current();

    nav.actions.setJumpOpen(true);
    expect(nav.current()).toBe(first);
    nav.actions.selectShortcut(1);
    expect(nav.current()).not.toBe(first);
  });

  test("Settings opens over where the user was, remembers its section, and esc returns", () => {
    const nav = createNavigation({ app: withData({ local: 3 }), storage: null });

    nav.actions.selectShortcut(1);
    nav.actions.openSettings();
    expect(nav.current().settings).toEqual({ section: "appearance", adding: false });
    nav.actions.openSettings("hosts", { adding: true });
    expect(nav.current().settings).toEqual({ section: "hosts", adding: true });
    nav.actions.closeSettings();
    expect(nav.current().settings).toBeNull();
    expect(String(nav.current().workspaceId)).toBe("local1");
    nav.actions.openSettings();
    expect(nav.current().settings?.section).toBe("hosts");
  });

  test("moving elsewhere closes Settings", () => {
    const nav = createNavigation({ app: withData({ local: 2 }), storage: null });

    nav.actions.openSettings("usage");
    nav.actions.setMode("orchestrate");
    expect(nav.current().settings).toBeNull();
    nav.actions.openSettings("usage");
    nav.actions.selectShortcut(1);
    expect(nav.current().settings).toBeNull();
  });

  test("a new session with no Workspace falls back to the one onboarding makes", async () => {
    const app = withData({ local: 0 });
    const asked: Array<string> = [];

    const nav = createNavigation({
      app,
      storage: null,
      ensureWorkspace: (hostKey) => {
        asked.push(hostKey);
        app.setState(withData({ local: 1 }).getState());

        return Promise.resolve(WorkspaceId.make("local0"));
      },
    });

    expect(nav.current().workspaceId).toBeNull();
    nav.actions.startNewSession();
    expect(nav.current().pane).toBe("new-session");
    await settle();

    expect(asked).toEqual(["local"]);
    expect(nav.current()).toMatchObject({ workspaceId: "local0", pane: "new-session" });
  });

  test("when no Workspace can be made, the stage goes back to the setup", async () => {
    const nav = createNavigation({
      app: withData({ local: 0 }),
      storage: null,
      ensureWorkspace: () => Promise.resolve(null),
    });

    nav.actions.startNewSession();
    await settle();

    expect(nav.current()).toMatchObject({ workspaceId: null, pane: "session" });
  });

  test("with a Workspace selected, a new session asks for nothing", () => {
    const asked: Array<string> = [];

    const nav = createNavigation({
      app: withData({ local: 2 }),
      storage: null,
      ensureWorkspace: (hostKey) => {
        asked.push(hostKey);

        return Promise.resolve(null);
      },
    });

    nav.actions.startNewSession();
    expect(asked).toEqual([]);
    expect(nav.current()).toMatchObject({ workspaceId: "local0", pane: "new-session" });
  });
});

describe("new session on another Host", () => {
  test("a remote Host with Workspaces: its first, with nothing asked", () => {
    const asked: Array<string> = [];

    const nav = createNavigation({
      app: withData({ local: 2, studio: 1 }),
      storage: null,
      ensureWorkspace: (hostKey) => {
        asked.push(hostKey);

        return Promise.resolve(null);
      },
    });

    nav.actions.selectWorkspace({ hostKey: "local", workspaceId: WorkspaceId.make("local1") });
    nav.actions.startNewSessionIn("studio", WorkspaceId.make("studio0"));
    expect(asked).toEqual([]);
    expect(nav.current()).toMatchObject({
      hostKey: "studio",
      workspaceId: "studio0",
      pane: "new-session",
    });
  });

  test("a remote Host with no Workspace: its home, while a local Workspace is selected", async () => {
    const app = withData({ local: 2, studio: 0 });
    const asked: Array<string> = [];

    const nav = createNavigation({
      app,
      storage: null,
      ensureWorkspace: (hostKey) => {
        asked.push(hostKey);

        return Promise.resolve().then(() => {
          app.setState(withData({ local: 2, studio: 1 }).getState());

          return WorkspaceId.make("studio0");
        });
      },
    });

    nav.actions.selectWorkspace({ hostKey: "local", workspaceId: WorkspaceId.make("local0") });
    nav.actions.startNewSessionIn("studio");
    // Meanwhile the stage is the remote Host's, busy.
    expect(nav.current()).toMatchObject({ hostKey: "studio", workspaceId: null });
    await settle();

    expect(asked).toEqual(["studio"]);
    expect(nav.current()).toMatchObject({
      hostKey: "studio",
      workspaceId: "studio0",
      pane: "new-session",
    });
  });

  test("moving on before the home arrives keeps where the user went", async () => {
    const app = withData({ local: 1, studio: 0 });
    let resolve: (id: WorkspaceId | null) => void = () => undefined;

    const nav = createNavigation({
      app,
      storage: null,
      ensureWorkspace: () => new Promise((r) => (resolve = r)),
    });

    nav.actions.startNewSessionIn("studio");
    nav.actions.startNewSessionIn("local", WorkspaceId.make("local0"));
    resolve(WorkspaceId.make("studio0"));
    await settle();
    expect(nav.current()).toMatchObject({ hostKey: "local", workspaceId: "local0" });
  });
});

describe("shell overlays", () => {
  test("one at a time: opening one closes the other; Escape closes whichever is open", () => {
    const nav = createNavigation({ app: withData({ local: 1 }), storage: null });
    const open = () => nav.store.getState().overlay._tag;

    nav.actions.openJump();
    nav.actions.setHelpOpen(true);
    expect(open()).toBe("Help");
    nav.actions.setJumpOpen(false);
    expect(open()).toBe("Help");
    nav.actions.openJump();
    expect(open()).toBe("Jump");
    expect(handleOverlayEscape({ key: "Escape", isComposing: false }, nav.actions)).toBe(true);
    expect(open()).toBe("None");
    expect(handleOverlayEscape({ key: "Escape", isComposing: false }, nav.actions)).toBe(false);
  });

  test("the ⌘O dialog is one of them, on the Host asked for", () => {
    const nav = createNavigation({ app: withData({ local: 1, studio: 1 }), storage: null });

    nav.actions.openJump();
    nav.actions.openFolder("studio");
    expect(nav.store.getState().overlay).toEqual(Overlay.Folder({ hostKey: "studio" }));
    nav.actions.setHelpOpen(true);
    expect(nav.store.getState().overlay).toEqual(Overlay.Help());
    nav.actions.openFolder();
    expect(handleOverlayEscape({ key: "Escape", isComposing: false }, nav.actions)).toBe(true);
    expect(nav.store.getState().overlay).toEqual(NO_OVERLAY);
  });

  test("Escape during IME composition, or another key, leaves the overlay open", () => {
    const nav = createNavigation({ app: withData({ local: 1 }), storage: null });

    nav.actions.openJump();
    expect(handleOverlayEscape({ key: "Escape", isComposing: true }, nav.actions)).toBe(false);
    expect(handleOverlayEscape({ key: "k", isComposing: false }, nav.actions)).toBe(false);
    expect(nav.store.getState().overlay).toEqual(Overlay.Jump());
  });
});

describe("the stage's races and overlays (15-11)", () => {
  const pending = () => {
    const asks: Array<(id: WorkspaceId | null) => void> = [];
    const ensureWorkspace = () => new Promise<WorkspaceId | null>((r) => asks.push(r));

    return { asks, ensureWorkspace };
  };

  test("a home that arrives after ⌘N moved to a Workspace on the same Host never replaces it", async () => {
    const app = withData({ local: 0, studio: 2 });
    const { asks, ensureWorkspace } = pending();
    const nav = createNavigation({ app, storage: null, ensureWorkspace });

    nav.actions.startNewSessionIn("local");
    app.setState(withData({ local: 2, studio: 2 }).getState());
    nav.actions.startNewSessionIn("local", WorkspaceId.make("local1"));
    asks[0]?.(WorkspaceId.make("local0"));
    await settle();

    expect(nav.current()).toMatchObject({ workspaceId: "local1", pane: "new-session" });
  });

  test("of two asks for one Host, an older one that finds nothing never closes the newer one's pane", async () => {
    const app = withData({ local: 0 });
    const { asks, ensureWorkspace } = pending();
    const nav = createNavigation({ app, storage: null, ensureWorkspace });

    nav.actions.startNewSessionIn("local");
    nav.actions.startNewSessionIn("local");
    asks[0]?.(null);
    await settle();
    expect(nav.current().pane).toBe("new-session");

    app.setState(withData({ local: 1 }).getState());
    asks[1]?.(WorkspaceId.make("local0"));
    await settle();
    expect(nav.current()).toMatchObject({ workspaceId: "local0", pane: "new-session" });
  });

  test("Settings closes every shell overlay, shortcut help and ⌘O included", () => {
    const nav = createNavigation({ app: withData({ local: 1 }), storage: null });

    for (const open of [
      () => nav.actions.setHelpOpen(true),
      () => nav.actions.openFolder("local"),
      () => nav.actions.openJump(),
      () => nav.actions.setPaletteOpen(true),
    ]) {
      nav.actions.closeSettings();
      open();
      nav.actions.openSettings("hosts");
      expect(nav.store.getState().overlay).toEqual(NO_OVERLAY);
    }
  });
});
