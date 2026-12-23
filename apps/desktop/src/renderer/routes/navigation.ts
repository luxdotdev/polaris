/**
 * Navigation: the user's choices (mode, Host, Workspace, session, sidebar
 * view, pane) in a zustand store, persisted per window, plus the actions the
 * shell and features use to move around. `useSelection()` resolves them.
 */
import type { SessionId, WorkspaceId } from "@polaris/protocol";
import { createLatest } from "@polaris/view-state";
import { Option, Schema } from "effect";
import { createStore, type StoreApi } from "zustand/vanilla";
import type { Route } from "../../shared/api.ts";
import { ViewId } from "../../shared/views.ts";
import { tracedAction } from "../features/selfTraces/actions.ts";
import type { AppState, AppStore } from "../store/store.ts";
import {
  initialNav,
  type NavState,
  recentKey,
  withRecent,
  type Selection,
  type SidebarView,
  resolveSelection,
  type SessionSort,
  type SettingsSection,
  workspaceKey,
} from "./selection.ts";
import { type BackForward, createPages, editPlaces, type Page } from "./history.ts";
import { reviewRoute } from "./review.ts";
import { NO_OVERLAY, Overlay, Stage, stageOf, viewedOf } from "./stage.ts";
import { timeSwitch } from "./switchTimer.ts";
import { barHosts, type BarHost, isRegistered, keyedWorkspaces } from "./topBar.ts";

export type NavStore = StoreApi<NavState>;

/** Every view but Orchestrate and Review follows the Workspace. */
const keepsMode = (mode: Route): Route => (mode === "review" ? "orchestrate" : mode);

const STORAGE_KEY = "polaris.navigation.v1";

const Persisted = Schema.Struct({
  mode: ViewId,
  hostKey: Schema.NullOr(Schema.String),
  workspaceId: Schema.NullOr(Schema.String),
  sessionId: Schema.NullOr(Schema.String),
  sidebar: Schema.Literals(["sessions", "needs-you"]),
  lastSession: Schema.Record(Schema.String, Schema.String),
  folded: Schema.Record(Schema.String, Schema.Boolean),
  collapsedHosts: Schema.optionalKey(Schema.Array(Schema.String)),
  hostOrder: Schema.optionalKey(Schema.Array(Schema.String)),
  recent: Schema.optionalKey(Schema.Array(Schema.String)),
  sessionSort: Schema.optionalKey(Schema.Literals(["active", "newest"])),
});

const decodePersisted = Schema.decodeUnknownOption(Schema.fromJsonString(Persisted));

/** The persisted navigation, or the defaults; storage can be missing or unreadable. */
export const loadNav = (storage: Pick<Storage, "getItem"> | null): NavState => {
  const raw = (() => {
    try {
      return storage?.getItem(STORAGE_KEY) ?? null;
    } catch {
      return null;
    }
  })();

  if (raw === null) return initialNav;

  return Option.match(decodePersisted(raw), {
    onNone: () => initialNav,
    // SAFETY: ids are opaque branded strings; a stale one resolves to the nearest that exists.
    onSome: (p) => ({ ...initialNav, ...(p as Partial<NavState>) }),
  });
};

const persistable = (nav: NavState) => ({
  mode: nav.mode,
  hostKey: nav.hostKey,
  workspaceId: nav.workspaceId,
  sessionId: nav.sessionId,
  sidebar: nav.sidebar,
  lastSession: nav.lastSession,
  folded: nav.folded,
  collapsedHosts: nav.collapsedHosts,
  hostOrder: nav.hostOrder,
  recent: nav.recent,
  sessionSort: nav.sessionSort,
});

export interface SessionTarget {
  readonly hostKey: string;
  readonly sessionId: SessionId;
}

export interface WorkspaceTarget {
  readonly hostKey: string;
  readonly workspaceId: WorkspaceId;
}

export interface ShellActions {
  readonly setMode: (mode: Route) => void;
  readonly selectSession: (target: SessionTarget) => void;
  /** `inputAt` is the input event's timeStamp, to time the switch. */
  readonly selectWorkspace: (target: WorkspaceTarget, inputAt?: number) => void;
  readonly selectHost: (hostKey: string, inputAt?: number) => void;
  /** ⌃1…⌃0: one of the first ten pinned chips. */
  readonly selectShortcut: (index: number, inputAt?: number) => void;
  readonly showSidebar: (view: SidebarView) => void;
  readonly openJump: () => void;
  readonly setJumpOpen: (open: boolean) => void;
  /** The Command Palette (⇧⌘P), one of the shell's overlays; it opens with `query` typed. */
  readonly setPaletteOpen: (open: boolean, query?: string) => void;
  readonly setHelpOpen: (open: boolean) => void;
  /** The ⌘O dialog, on `hostKey` (the selected Host when omitted). */
  readonly openFolder: (hostKey?: string | null) => void;
  readonly closeFolder: () => void;
  /** Closes the shell's overlay (Mission Control, palette, shortcut help, ⌘O); true when one was open. */
  readonly closeOverlay: () => boolean;
  readonly startNewSession: () => void;
  /** New session on another Host or Workspace: its first Workspace, or its home, when none is given. */
  readonly startNewSessionIn: (hostKey: string, workspaceId?: WorkspaceId | null) => void;
  readonly closeNewSession: () => void;
  /**
   * The New schedule page of a Workspace (features/schedule), spanning Intent and Output; with
   * none given, the Host's first Workspace or its home, as New session.
   */
  readonly openSchedules: (hostKey: string, workspaceId?: WorkspaceId | null) => void;
  readonly toggleFolded: (key: string, open: boolean) => void;
  /** Collapses a Host's Workspace chips in the top bar, or expands them again. */
  readonly toggleHostCollapsed: (hostKey: string) => void;
  /** Keeps `order` (every Host's key) as the Hosts' order on this Mac. */
  readonly orderHosts: (order: ReadonlyArray<string>) => void;
  readonly setSessionSort: (sort: SessionSort) => void;
  /** Settings over the three zones (⌘,); the last section when none is given. */
  readonly openSettings: (
    section?: SettingsSection,
    options?: { readonly adding?: boolean }
  ) => void;
  /** Back to where the user was (esc). */
  readonly closeSettings: () => void;
  /** The page shown before this one (the mouse's back button, ⌘[); in Edit, the place. */
  readonly back: () => void;
  readonly forward: () => void;
  readonly canGoBack: () => boolean;
  readonly canGoForward: () => boolean;
}

export interface Navigation {
  readonly store: NavStore;
  readonly actions: ShellActions;
  /** The selection as it stands, resolved against the data. */
  readonly current: () => Selection;
  /** Stops listening and writes any pending change: a closing window, or a test's end. */
  readonly dispose: () => void;
}

const barOf = (
  app: AppState,
  { collapsedHosts, hostOrder }: Pick<NavState, "collapsedHosts" | "hostOrder">
): ReadonlyArray<BarHost> =>
  barHosts({
    hosts: app.hosts,
    models: app.hostModels,
    collapsed: collapsedHosts,
    order: hostOrder,
  });

const sameSelection = (a: Selection, b: Selection) =>
  a.mode === b.mode &&
  a.hostKey === b.hostKey &&
  a.workspaceId === b.workspaceId &&
  a.sessionId === b.sessionId &&
  a.pane === b.pane &&
  a.sidebar === b.sidebar &&
  a.settings === b.settings &&
  a.shared === b.shared;

export interface NavigationInput {
  readonly app: AppStore;
  readonly storage: Storage | null;
  /**
   * A new session with no Workspace on the Host asks for one (onboarding's home fallback);
   * null when none could be made, which the callee has already told the user.
   */
  readonly ensureWorkspace?: (hostKey: string) => Promise<WorkspaceId | null>;
}

export const createNavigation = ({
  app,
  storage,
  ensureWorkspace,
}: NavigationInput): Navigation => {
  const store = createStore<NavState>(() => loadNav(storage));
  const set = (patch: Partial<NavState>) => store.setState(patch);

  let lastSection: SettingsSection = "appearance";
  // The page waiting for a Workspace: only the newest ask may fill it or close it.
  const asks = createLatest<"pane">();

  /** Fills the pending page with the Host's Workspace (or its home) once one arrives. */
  const awaitWorkspace = (hostKey: string, pane: "new-session" | "new-schedule") => {
    if (ensureWorkspace === undefined) return;

    void asks
      .run("pane", () => ensureWorkspace(hostKey))
      .then(
        Option.map((id) => {
          const nav = store.getState();

          if (nav.pane !== pane || nav.hostKey !== hostKey) return;

          set(id === null ? { pane: "session" } : { workspaceId: id, sessionId: null });
        })
      );
  };

  /** Any move but to New session or New schedule abandons the page and its pending ask. */
  const leavePage = (patch: Partial<NavState>) => {
    asks.cancel("pane");
    set({ ...patch, pane: "session" });
  };

  let cache: { nav: NavState; app: AppState; selection: Selection } | null = null;

  /** Stable between changes, so it can back `useSyncExternalStore`. */
  const current = () => {
    const state = app.getState();
    const nav = store.getState();

    if (
      cache !== null &&
      cache.nav === nav &&
      cache.app.hosts === state.hosts &&
      cache.app.hostModels === state.hostModels
    ) {
      return cache.selection;
    }

    const selection = resolveSelection({ nav, bar: barOf(state, nav), models: state.hostModels });

    const unchanged = cache !== null && sameSelection(cache.selection, selection);

    cache = {
      nav,
      app: state,
      selection: unchanged && cache !== null ? cache.selection : selection,
    };

    return cache.selection;
  };

  /** Remembers the open session of the Workspace being left, so switching back restores it. */
  const remembered = () => {
    const { hostKey, workspaceId, sessionId } = current();
    const { lastSession } = store.getState();

    return hostKey === null || workspaceId === null || sessionId === null
      ? lastSession
      : { ...lastSession, [workspaceKey(hostKey, workspaceId)]: sessionId };
  };

  const selectWorkspace = ({ hostKey, workspaceId }: WorkspaceTarget, inputAt?: number) => {
    leavePage({
      lastSession: remembered(),
      recent: withRecent(store.getState().recent, recentKey("workspace", hostKey, workspaceId)),
      hostKey,
      workspaceId,
      sessionId: null,
      shared: null,
      // Edit, Data, Traces and the rest follow the Workspace: choosing another one keeps them open.
      mode: keepsMode(store.getState().mode),
      settings: null,
    });
    timeSwitch(inputAt);
  };

  const selectHost = (hostKey: string, inputAt?: number) => {
    leavePage({
      lastSession: remembered(),
      hostKey,
      workspaceId: null,
      sessionId: null,
      shared: null,
      settings: null,
    });
    timeSwitch(inputAt);
  };

  const startNewSessionIn = (hostKey: string, workspaceId: WorkspaceId | null = null) => {
    // A hidden Workspace counts: ⌘N in one open from Mission Control starts there.
    const shown = isRegistered(app.getState().hostModels, hostKey, workspaceId);

    set({
      pane: "new-session",
      mode: "orchestrate",
      settings: null,
      shared: null,
      hostKey,
      workspaceId: shown ? workspaceId : null,
      sessionId: null,
      newSessionAsks: store.getState().newSessionAsks + 1,
    });

    // The stage shows the setup, busy, until the Host's Workspace (or its home) arrives.
    if (shown) asks.cancel("pane");
    else awaitWorkspace(hostKey, "new-session");
  };

  const openSchedules = (hostKey: string, workspaceId: WorkspaceId | null = null) => {
    const shown = isRegistered(app.getState().hostModels, hostKey, workspaceId);

    set({
      pane: "new-schedule",
      mode: "orchestrate",
      settings: null,
      shared: null,
      hostKey,
      workspaceId: shown ? workspaceId : null,
      sessionId: null,
    });

    if (shown) asks.cancel("pane");
    else awaitWorkspace(hostKey, "new-schedule");
  };

  const exists = (hostKey: string, sessionId: SessionId, archived: boolean) => {
    const entry = app.getState().hostModels[hostKey]?.sessions.get(sessionId);

    return entry !== undefined && (archived || entry.session.state !== "archived");
  };

  const isArchived = (hostKey: string, sessionId: SessionId) =>
    app.getState().hostModels[hostKey]?.sessions.get(sessionId)?.session.state === "archived";

  const live = (page: Page) => {
    if (page.kind === "session") return exists(page.hostKey, page.sessionId, page.archived);
    const { subject } = page;

    // A session's Turns stay reviewable once it's archived.
    return subject?.kind !== "session" || exists(subject.hostKey, subject.sessionId, true);
  };

  const shown = (): Page | undefined => {
    const stage = stageOf(current());

    if (Stage.$is("Review")(stage))
      return { kind: "review", subject: reviewRoute.getState().subject };

    const viewed = viewedOf(stage);

    return viewed === null
      ? undefined
      : {
          kind: "session",
          ...viewed,
          archived: isArchived(viewed.hostKey, viewed.sessionId),
        };
  };

  const pages = createPages({
    shown,
    live,
    open: (page) => {
      if (page.kind === "session") {
        actions.selectSession(page);

        return;
      }

      reviewRoute.setState({ subject: page.subject });
      leavePage({ mode: "review", settings: null, shared: null });
    },
  });

  /** In Edit, Back and Forward move through the Editor's places instead. */
  const backForward = (): BackForward | null =>
    current().mode === "edit" ? editPlaces.current : pages;

  /** Closing an overlay closes it only if it is the one open. */
  const toggle = (open: boolean, overlay: Overlay) => {
    if (open) set({ overlay });
    else if (Overlay.$is(overlay._tag)(store.getState().overlay)) set({ overlay: NO_OVERLAY });
  };

  const actions: ShellActions = {
    // Another mode abandons New session; Orchestrate again (or from Settings) keeps it.
    setMode: (mode) =>
      mode === "orchestrate" ? set({ mode, settings: null }) : leavePage({ mode, settings: null }),
    selectSession: ({ hostKey, sessionId }) => {
      const entry = app.getState().hostModels[hostKey]?.sessions.get(sessionId);

      // Another person's session opens in the pane; your Host and Workspace stay chosen.
      if (app.getState().sharedHosts.some((h) => h.key === hostKey)) {
        leavePage({
          recent: withRecent(store.getState().recent, recentKey("session", hostKey, sessionId)),
          shared: { hostKey, sessionId },
          mode: "orchestrate",
          settings: null,
        });

        return;
      }

      leavePage({
        shared: null,
        recent: withRecent(store.getState().recent, recentKey("session", hostKey, sessionId)),
        hostKey,
        sessionId,
        // Unknown until its Host lists it: `settleArchived` decides then.
        readsArchived: entry === undefined || entry.session.state === "archived",
        workspaceId: entry?.session.workspaceId ?? store.getState().workspaceId,
        mode: "orchestrate",
        settings: null,
      });
    },
    selectWorkspace,
    selectHost,
    selectShortcut: (index, inputAt) => {
      const target = keyedWorkspaces(barOf(app.getState(), store.getState()))[index];

      if (target !== undefined)
        selectWorkspace({ hostKey: target.hostKey, workspaceId: target.workspace.id }, inputAt);
    },
    showSidebar: (sidebar) => set({ sidebar }),
    // One shell overlay at a time: opening one replaces the other.
    openJump: () => set({ overlay: Overlay.Jump() }),
    setJumpOpen: (open) => toggle(open, Overlay.Jump()),
    setPaletteOpen: (open, query = "") => toggle(open, Overlay.Palette({ query })),
    setHelpOpen: (open) => toggle(open, Overlay.Help()),
    openFolder: (hostKey = null) => set({ overlay: Overlay.Folder({ hostKey }) }),
    closeFolder: () => toggle(false, Overlay.Folder({ hostKey: null })),
    closeOverlay: () => {
      if (Overlay.$is("None")(store.getState().overlay)) return false;
      set({ overlay: NO_OVERLAY });

      return true;
    },
    startNewSession: () => {
      const { hostKey, workspaceId } = current();

      if (hostKey !== null) return startNewSessionIn(hostKey, workspaceId);
      asks.cancel("pane");
      set({ pane: "new-session", mode: "orchestrate", settings: null, shared: null });
    },
    startNewSessionIn,
    closeNewSession: () => leavePage({}),
    openSchedules,
    toggleFolded: (key, open) => set({ folded: { ...store.getState().folded, [key]: !open } }),
    toggleHostCollapsed: (hostKey) => {
      const collapsed = store.getState().collapsedHosts;

      set({
        collapsedHosts: collapsed.includes(hostKey)
          ? collapsed.filter((key) => key !== hostKey)
          : [...collapsed, hostKey],
      });
    },
    orderHosts: (hostOrder) => set({ hostOrder }),
    setSessionSort: (sessionSort) => set({ sessionSort }),
    openSettings: (section, options) => {
      lastSection = section ?? lastSection;
      set({
        settings: { section: lastSection, adding: options?.adding ?? false },
        overlay: NO_OVERLAY,
      });
    },
    closeSettings: () => set({ settings: null }),
    back: () => backForward()?.back(),
    forward: () => backForward()?.forward(),
    canGoBack: () => backForward()?.canGoBack() ?? false,
    canGoForward: () => backForward()?.canGoForward() ?? false,
  };

  /** The chosen session is live (listed so, or unarchived): archiving it now moves on from it. */
  const settleArchived = () => {
    const { hostKey, sessionId, readsArchived } = store.getState();

    if (!readsArchived || hostKey === null || sessionId === null) return;

    if (exists(hostKey, sessionId, false)) set({ readsArchived: false });
  };

  const offApp = app.subscribe((state, prev) => {
    if (state.hosts !== prev.hosts || state.hostModels !== prev.hostModels) {
      settleArchived();
      // A session chosen before it arrived is shown once it does.
      pages.record();
    }
  });

  const offPages = store.subscribe(pages.record);
  const offReview = reviewRoute.subscribe(pages.record);

  let timer: ReturnType<typeof setTimeout> | null = null;

  const persist = () => {
    timer = null;

    try {
      storage?.setItem(STORAGE_KEY, JSON.stringify(persistable(store.getState())));
    } catch {
      // Storage can be unavailable; navigation then lasts for this session only.
    }
  };

  const offPersist = store.subscribe(() => {
    if (timer === null) timer = setTimeout(persist, 300);
  });

  const dispose = () => {
    for (const off of [offApp, offPages, offReview, offPersist]) off();
    asks.cancel("pane");

    if (timer === null) return;
    clearTimeout(timer);
    persist();
  };

  // Moving around is a user action (features/selfTraces/actions.ts); what it loads joins its Span.
  const traced: ShellActions = {
    ...actions,
    setMode: tracedAction("nav.mode", "Switch mode", actions.setMode),
    selectSession: tracedAction("nav.session", "Select session", actions.selectSession),
    selectWorkspace: tracedAction("nav.workspace", "Select workspace", actions.selectWorkspace),
    selectHost: tracedAction("nav.host", "Select host", actions.selectHost),
    back: tracedAction("nav.back", "Back", actions.back),
    forward: tracedAction("nav.forward", "Forward", actions.forward),
  };

  return { store, actions: traced, current, dispose };
};
