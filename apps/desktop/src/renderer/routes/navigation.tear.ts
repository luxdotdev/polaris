/**
 * Interleaving model (ADR 0143) for navigation's pages (15-11, LA-H1): ⌘N on a Host with no
 * Workspace asks for one; the user moves on in any order while the asks are answered late.
 */
import { WorkspaceId } from "@polaris/protocol";
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import { createStore, type StoreApi } from "zustand/vanilla";
import type { Route } from "../../shared/api.ts";
import { type AppState, initialState } from "../store/store.ts";
import { hostModel, hostView, workspaces } from "./fixtures.testing.ts";
import { createNavigation, type Navigation } from "./navigation.ts";
import { startsNewSession, Stage, stageOf } from "./stage.ts";

const HOME = WorkspaceId.make("local0");

type Act =
  | { readonly op: "new"; readonly hostKey: "local" | "studio" }
  | { readonly op: "mode"; readonly mode: Route }
  | { readonly op: "settings" | "closeSettings" | "closeNew" | "host" | "workspace" }
  | { readonly op: "reply"; readonly index: number; readonly made: boolean };

interface Ask {
  readonly answer: (id: WorkspaceId | null) => void;
  /** The user left the page it fills before it was answered. */
  left: boolean;
}

interface App {
  readonly app: StoreApi<AppState>;
  readonly nav: Navigation;
  readonly asks: Ask[];
  /** An answer filled a page the user was still on, so the home may be chosen. */
  homeAllowed: boolean;
  readonly restoreFrame: () => void;
}

/** Frames never run here; switch timing asks for them. */
const stubFrame = () => {
  const original = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = () => 0;

  return () => {
    globalThis.requestAnimationFrame = original;
  };
};

interface Snap {
  readonly pending: number;
  readonly mode: Route;
  readonly pane: string;
  readonly onHome: boolean;
  readonly homeAllowed: boolean;
  readonly rawStartsNew: boolean;
  readonly resolvedStartsNew: boolean;
  readonly rawShared: boolean;
  readonly resolvedShared: boolean;
}

const drain = () => new Promise((resolve) => setTimeout(resolve, 0));

const data = (homes: number) => ({
  hosts: [hostView("local"), hostView("studio")],
  hostModels: {
    local: hostModel(workspaces("local", homes)),
    studio: hostModel(workspaces("studio", 2)),
  },
});

/** Every move but ⌘N and Settings over the page abandons it. */
const leaves = (a: Act) =>
  a.op === "host" ||
  a.op === "workspace" ||
  a.op === "closeNew" ||
  a.op === "new" ||
  (a.op === "mode" && a.mode !== "orchestrate");

/** The user's own move: anything but an answer to an ask. */
const move = (nav: Navigation, a: Exclude<Act, { readonly op: "reply" }>) => {
  const { actions } = nav;

  if (a.op === "new") return actions.startNewSessionIn(a.hostKey);

  if (a.op === "mode") return actions.setMode(a.mode);

  if (a.op === "workspace")
    return actions.selectWorkspace({ hostKey: "studio", workspaceId: WorkspaceId.make("studio0") });

  const simple = {
    settings: () => actions.openSettings("hosts"),
    closeSettings: actions.closeSettings,
    closeNew: actions.closeNewSession,
    host: () => actions.selectHost("studio"),
  };

  simple[a.op]();
};

/** The Host answers an ask: with its home, made now, or with nothing. */
const answer = (m: App, index: number, made: boolean) => {
  const [ask] = m.asks.splice(index, 1);

  if (ask === undefined) return;

  if (made) m.app.setState(data(1));

  // Only the newest ask fills the page; one still on it may choose the home.
  if (made && !ask.left) m.homeAllowed = true;
  ask.answer(made ? HOME : null);
};

const navHost = host<App, Act, null, Snap>({
  open: () => {
    const app = createStore<AppState>(() => ({ ...initialState, ...data(0) }));
    const asks: Ask[] = [];

    const ensureWorkspace = () =>
      new Promise<WorkspaceId | null>((resolve) => {
        asks.push({ answer: resolve, left: false });
      });

    return {
      app,
      nav: createNavigation({ app, storage: null, ensureWorkspace }),
      asks,
      homeAllowed: false,
      restoreFrame: stubFrame(),
    };
  },
  async act(m, a) {
    if (leaves(a)) for (const ask of m.asks) ask.left = true;

    if (a.op === "reply") answer(m, a.index, a.made);
    else move(m.nav, a);
    await drain();

    return null;
  },
  observe: (m) => {
    const raw = m.nav.store.getState();
    const resolved = m.nav.current();

    return {
      pending: m.asks.length,
      mode: raw.mode,
      pane: raw.pane,
      onHome: raw.hostKey === "local" && raw.workspaceId === HOME,
      homeAllowed: m.homeAllowed,
      rawStartsNew: startsNewSession(stageOf(raw)),
      resolvedStartsNew: startsNewSession(stageOf(resolved)),
      rawShared: Stage.$is("Shared")(stageOf(raw)),
      resolvedShared: Stage.$is("Shared")(stageOf(resolved)),
    };
  },
  async close(m) {
    for (const ask of m.asks.splice(0)) ask.answer(null);
    await drain();
    m.nav.dispose();
    m.restoreFrame();
  },
});

export default test<Act, null, { nav: typeof navHost }>({
  id: "navigation-pages",
  maxSteps: 16,
  concurrency: 2,
  hosts: { nav: navHost },
  state: () => null,
  choices(w): Choice<Act>[] {
    const out: Choice<Act>[] = [
      choice<Act>({ op: "new", hostKey: "local" }, 4),
      choice<Act>({ op: "new", hostKey: "studio" }, 1),
      choice<Act>({ op: "mode", mode: "edit" }, 2),
      choice<Act>({ op: "mode", mode: "review" }, 1),
      choice<Act>({ op: "mode", mode: "orchestrate" }, 2),
      choice<Act>({ op: "settings" }, 1),
      choice<Act>({ op: "closeSettings" }, 1),
      choice<Act>({ op: "closeNew" }, 1),
      choice<Act>({ op: "host" }, 1),
      choice<Act>({ op: "workspace" }, 1),
    ];

    for (let index = 0; index < w.snapshots.nav.pending; index++)
      for (const made of [true, false]) out.push(choice<Act>({ op: "reply", index, made }, 3));

    return out;
  },
  act(w, a) {
    w.hosts.nav.send(a);
  },
  check(w) {
    const snap = w.snapshots.nav;

    if (snap.onHome) expect(snap.homeAllowed, "an-abandoned-ask-never-lands").toEqual(true);

    if (snap.mode !== "orchestrate")
      expect(snap.pane, "another-mode-abandons-the-page").toEqual("session");

    expect(snap.rawStartsNew, "raw-and-resolved-agree-on-new-session").toEqual(
      snap.resolvedStartsNew
    );
    expect(snap.rawShared, "raw-and-resolved-agree-on-shared").toEqual(snap.resolvedShared);
  },
});
