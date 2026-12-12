import { afterEach, describe, expect, test } from "bun:test";
import { SessionId, WorkspaceId } from "@polaris/protocol";
import { createStore } from "zustand/vanilla";
import { VIEW_IDS } from "../../shared/views.ts";
import { type AppState, initialState } from "../store/store.ts";
import { hostModel, hostView, workspaces } from "./fixtures.testing.ts";
import { createNavigation as makeNavigation } from "./navigation.ts";
import { Stage, startsNewSession, stageOf } from "./stage.ts";

globalThis.requestAnimationFrame ??= () => 0;

// Each navigation listens to the module-level Review route: let go after every test.
const made: Array<ReturnType<typeof makeNavigation>> = [];

const createNavigation = (input: Parameters<typeof makeNavigation>[0]) => {
  const nav = makeNavigation(input);

  made.push(nav);

  return nav;
};

afterEach(() => {
  for (const nav of made.splice(0)) nav.dispose();
});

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

const settle = async () => {
  for (let i = 0; i < 4; i++) await Promise.resolve();
};

/** A ⌘N on a Host with no Workspace, its ask still out. */
const pendingAsk = () => {
  const app = withData({ local: 0 });
  const asks: Array<(id: WorkspaceId | null) => void> = [];

  const nav = createNavigation({
    app,
    storage: null,
    ensureWorkspace: () => new Promise<WorkspaceId | null>((r) => asks.push(r)),
  });

  nav.actions.startNewSessionIn("local");

  /** The Workspace arrives and the ask answers with it. */
  const answer = async () => {
    app.setState(withData({ local: 1 }).getState());
    asks[0]?.(WorkspaceId.make("local0"));
    await settle();
  };

  return { app, nav, answer };
};

describe("leaving a page abandons it (LA-H1)", () => {
  test.each(VIEW_IDS.filter((m) => m !== "orchestrate"))(
    "switching to %s closes New session, so coming back shows the session pane",
    (mode) => {
      const nav = createNavigation({ app: withData({ local: 2 }), storage: null });

      nav.actions.startNewSession();
      nav.actions.setMode(mode);
      expect(startsNewSession(stageOf(nav.current()))).toBe(false);
      nav.actions.setMode("orchestrate");

      expect(Stage.$is("NoSession")(stageOf(nav.current()))).toBe(true);
    }
  );

  test("the Workspace a pending ⌘N asked for never lands after the user moved to another mode", async () => {
    const { nav, answer } = pendingAsk();

    nav.actions.setMode("edit");
    await answer();

    expect(nav.store.getState().workspaceId).toBeNull();
    expect(nav.store.getState().pane).toBe("session");
  });

  test.each([
    [
      "closing New session",
      (n: ReturnType<typeof pendingAsk>["nav"]) => n.actions.closeNewSession(),
    ],
    [
      "choosing the Host",
      (n: ReturnType<typeof pendingAsk>["nav"]) => n.actions.selectHost("local"),
    ],
    [
      "opening Settings and coming back",
      (n: ReturnType<typeof pendingAsk>["nav"]) => {
        n.actions.openSettings("hosts");
        n.actions.setMode("review");
        n.actions.setMode("orchestrate");
      },
    ],
  ] as const)("%s cancels the pending ask", async (_, leave) => {
    const { nav, answer } = pendingAsk();

    leave(nav);
    await answer();

    expect(nav.store.getState().workspaceId).toBeNull();
  });

  test("⌘N with no Host closes a shared session in the raw state too, not only in the resolved one", () => {
    const app = createStore<AppState>(() => ({
      ...initialState,
      sharedHosts: [{ ...hostView("shared:friend"), shared: true }],
    }));

    const nav = createNavigation({ app, storage: null });

    nav.actions.selectSession({ hostKey: "shared:friend", sessionId: SessionId.make("theirs") });
    nav.actions.startNewSession();

    expect(nav.store.getState().shared).toBeNull();
    expect(Stage.$is("Shared")(stageOf(nav.store.getState()))).toBe(false);
  });
});

describe("a disposed navigation lets go (LA-M6)", () => {
  test("dispose writes the pending change at once, so a closing window keeps it", () => {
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

    const nav = createNavigation({ app: withData({ local: 1 }), storage });

    nav.actions.showSidebar("needs-you");
    nav.dispose();

    expect([...items.values()].some((v) => v.includes('"sidebar":"needs-you"'))).toBe(true);
  });
});
