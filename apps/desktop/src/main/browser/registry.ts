/**
 * Every Agent Session's Browser in main: its tabs (`tabs.ts`), the views behind them (`ViewHost`,
 * Electron in `views.ts`), where each session's Browser shows (`places.ts`) and which are claimed
 * on their Hosts, and what is kept across restarts. Tabs are resolved only here, always with the session the caller named.
 */
import type { SessionId, WorkspaceId } from "@polaris/protocol";
import { Predicate } from "effect";
import {
  type BrowserAbout,
  type BrowserAt,
  type BrowserBounds,
  type BrowserPickResult,
  type BrowserTab,
  type BrowserTabChange,
  BrowserTabEvent,
  type BrowserTabId,
  type BrowserTabOpener,
} from "../../shared/browserContract.ts";
import { urlFromInput } from "./navigation.ts";
import {
  broughtBack,
  hiddenAt,
  keyAt,
  layoutOf,
  NOWHERE,
  type Places,
  poppedOut,
  shownAt,
  type Surface,
  surfaceOf,
  windowVisible,
} from "./places.ts";
import {
  activated,
  changed,
  emptyTabs,
  MAX_TABS,
  findTab,
  kept,
  type KeptSession,
  keyOf,
  newTab,
  remembered,
  restored,
  sessionKey,
  type SessionTabs,
  withoutTab,
  withTab,
} from "./tabs.ts";

/** A request named a tab, URL or session main won't act on. */
export class BrowserRefused extends Error {
  readonly code = "BrowserRefused";
}

export type TabChange = typeof BrowserTabChange.Type;

/** The window a view sits in: null is the main one, else the `sessionKey` of a popped-out one. */
export type ViewHome = string | null;

/** The views behind tabs: Electron in the app, a fake in tests. */
export interface ViewHost {
  /** Creates the tab's view in its Workspace's partition, hidden in `home`, and loads `tab.url`; once per tab. */
  readonly create: (
    tab: BrowserTab,
    place: { hostKey: string; workspaceId: WorkspaceId },
    home: ViewHome
  ) => void;
  /** Moves the tab's live view into another window, hidden there until `show`; nothing reloads. */
  readonly move: (tabId: BrowserTabId, home: ViewHome) => void;
  readonly load: (tabId: BrowserTabId, url: string) => void;
  readonly back: (tabId: BrowserTabId) => void;
  readonly forward: (tabId: BrowserTabId) => void;
  readonly reload: (tabId: BrowserTabId, ignoreCache: boolean) => void;
  readonly devtools: (tabId: BrowserTabId, open: boolean) => void;
  /** Pick mode in the tab: the clicked element, or null when cancelled (ENG-618). */
  readonly pick: (tabId: BrowserTabId) => Promise<BrowserPickResult | null>;
  /** Ends the tab's pick mode; its `pick` answers null. */
  readonly cancelPick: (tabId: BrowserTabId) => void;
  /** Puts exactly these tabs on screen, each in its window (empty bounds cover it). */
  readonly show: (tabs: ReadonlyMap<BrowserTabId, BrowserBounds>) => void;
  readonly destroy: (tabId: BrowserTabId) => void;
}

/** `browser.claim` and `browser.release` on the session's Host; failures are the caller's to log. */
export interface Hosting {
  readonly claim: (hostKey: string, sessionId: SessionId) => void;
  readonly release: (hostKey: string, sessionId: SessionId) => void;
}

/** A session to pop out, as the main window's renderer describes it. */
export interface PopOut extends BrowserAt {
  readonly workspaceId: WorkspaceId;
  readonly about: BrowserAbout;
}

/** The windows of popped-out sessions, by `sessionKey`: Electron in the app, a fake in tests. */
export interface WindowHost {
  /** Opens the session's window at once; throws when it can't. */
  readonly open: (key: string, input: PopOut) => void;
  readonly focus: (key: string) => void;
  /** Closes the window; a no-op once it is gone. */
  readonly close: (key: string) => void;
  /** The session's active tab, or none, for the window's title. */
  readonly showing: (key: string, tab: BrowserTab | null) => void;
}

export interface RegistryDeps {
  readonly views: ViewHost;
  readonly windows: WindowHost;
  readonly hosting: Hosting;
  /** Kept sessions as last saved, the least recently changed first. */
  readonly kept: ReadonlyArray<KeptSession>;
  readonly save: (sessions: ReadonlyArray<KeptSession>) => void;
  readonly nextId: () => BrowserTabId;
  /** The session's Workspace as its Host has it, or null for a session the Host doesn't know. */
  readonly workspaceOf: (hostKey: string, sessionId: SessionId) => Promise<WorkspaceId | null>;
}

export interface OpenTab {
  readonly hostKey: string;
  readonly sessionId: SessionId;
  /** The Workspace the caller expects; refused unless it is the session's own. */
  readonly workspaceId?: WorkspaceId | undefined;
  readonly url: string;
  readonly openedBy: BrowserTabOpener;
}

type Listener = (event: BrowserTabEvent) => void;

export const createRegistry = (deps: RegistryDeps) => {
  const sessions = new Map<string, SessionTabs>();
  const listeners = new Map<string, Set<Listener>>();
  const created = new Set<BrowserTabId>();
  let keptSessions = deps.kept;

  let places: Places = NOWHERE;
  /** What the Hosts were last told, by `sessionKey`. */
  let claimed = new Map<string, BrowserAt>();
  const windowListeners = new Set<(windows: ReadonlyArray<BrowserAt>) => void>();

  const activeOf = (key: string) => {
    const state = sessions.get(key);

    return state === undefined || state.active === null ? null : findTab(state, state.active);
  };

  const emit = (key: string, event: BrowserTabEvent) => {
    if (places.windows.has(key)) deps.windows.showing(key, activeOf(key));

    for (const listener of listeners.get(key) ?? []) listener(event);
  };

  const keep = (state: SessionTabs) => {
    keptSessions = remembered(keptSessions, keyOf(state), kept(state));
    deps.save(keptSessions);
  };

  /** The session's tabs, restored from what was kept the first time they are asked for. */
  const stateOf = (hostKey: string, sessionId: SessionId): SessionTabs | null => {
    const key = sessionKey(hostKey, sessionId);
    const live = sessions.get(key);

    if (live !== undefined) return live;

    const saved = keptSessions.find((session) => keyOf(session) === key);

    if (saved === undefined) return null;

    const state = restored(saved, deps.nextId);

    sessions.set(key, state);

    return state;
  };

  const set = (state: SessionTabs) => {
    sessions.set(keyOf(state), state);
    keep(state);
  };

  const homeOf = (key: string): ViewHome => (surfaceOf(places, key) === "window" ? key : null);

  const ensureView = (state: SessionTabs, tab: BrowserTab) => {
    if (created.has(tab.tabId)) return;
    created.add(tab.tabId);
    deps.views.create(
      tab,
      { hostKey: state.hostKey, workspaceId: state.workspaceId },
      homeOf(keyOf(state))
    );
  };

  /** Puts each shown session's active tab on screen, creating its view on first sight. */
  const paint = () => {
    const onScreen = new Map<BrowserTabId, BrowserBounds>();

    for (const at of layoutOf(places).shown) {
      const state = sessions.get(keyAt(at));
      const tab = activeOf(keyAt(at));

      if (state === undefined || tab === null) continue;
      ensureView(state, tab);
      onScreen.set(tab.tabId, at.bounds);
    }

    deps.views.show(onScreen);
  };

  /** Tells the Hosts which Browsers left the screen, then which came onto it. */
  const claim = () => {
    const now = new Map(layoutOf(places).claimed.map((at) => [keyAt(at), at]));

    for (const [key, at] of claimed)
      if (!now.has(key)) deps.hosting.release(at.hostKey, at.sessionId);

    for (const [key, at] of now)
      if (!claimed.has(key)) deps.hosting.claim(at.hostKey, at.sessionId);

    claimed = now;
  };

  const place = (next: Places) => {
    places = next;
    claim();
    paint();
  };

  /** The tab, only when it belongs to the session the caller named. */
  const owned = (hostKey: string, sessionId: SessionId, tabId: BrowserTabId) => {
    const state = stateOf(hostKey, sessionId);
    const tab = state === null ? null : findTab(state, tabId);

    if (state === null || tab === null) throw new BrowserRefused("No such tab in this session");

    return { state, tab };
  };

  const openTab = async ({ hostKey, sessionId, workspaceId, url, openedBy }: OpenTab) => {
    const target = urlFromInput(url);

    if (target === null) throw new BrowserRefused(`A tab can't open ${url}`);

    const existing = stateOf(hostKey, sessionId);

    // Main asks the Host, never the caller, which partition a session's first tab gets.
    const workspace = existing?.workspaceId ?? (await deps.workspaceOf(hostKey, sessionId));

    if (workspace === null) throw new BrowserRefused("No such session");

    if (workspaceId !== undefined && workspaceId !== workspace)
      throw new BrowserRefused("This session's browser is in another workspace");

    const before = stateOf(hostKey, sessionId) ?? emptyTabs(hostKey, sessionId, workspace);

    if (before.tabs.length >= MAX_TABS) throw new BrowserRefused("This session has too many tabs");

    const tab = newTab(deps.nextId(), sessionId, target, openedBy);
    const state = withTab(before, tab);

    set(state);
    emit(
      keyOf(state),
      BrowserTabEvent.cases.Opened.make({ tab, byAgent: !Predicate.isTagged(openedBy, "User") })
    );
    // Agents drive their tabs at once, on screen or not.
    ensureView(state, tab);
    paint();

    return tab;
  };

  const closeTab = (hostKey: string, sessionId: SessionId, tabId: BrowserTabId) => {
    const { state } = owned(hostKey, sessionId, tabId);
    const next = withoutTab(state, tabId);

    set(next);

    if (created.delete(tabId)) deps.views.destroy(tabId);
    emit(keyOf(next), BrowserTabEvent.cases.Closed.make({ tabId }));

    if (next.active !== null && next.active !== state.active)
      emit(keyOf(next), BrowserTabEvent.cases.Activated.make({ tabId: next.active }));

    paint();
  };

  const activateTab = (hostKey: string, sessionId: SessionId, tabId: BrowserTabId) => {
    const { state } = owned(hostKey, sessionId, tabId);

    if (state.active === tabId) return;
    set(activated(state, tabId));
    emit(keyOf(state), BrowserTabEvent.cases.Activated.make({ tabId }));
    paint();
  };

  /** A view reported a change: the tab's model follows it. */
  const tabChanged = (tabId: BrowserTabId, change: Partial<TabChange>) => {
    for (const state of sessions.values()) {
      const tab = findTab(state, tabId);

      if (tab === null) continue;

      const full: TabChange = {
        url: change.url ?? tab.url,
        title: change.title === undefined ? tab.title : change.title,
        loading: change.loading ?? tab.loading,
        canGoBack: change.canGoBack ?? tab.canGoBack,
        canGoForward: change.canGoForward ?? tab.canGoForward,
        hostAddress: change.hostAddress ?? tab.hostAddress,
        agentDriving: change.agentDriving ?? tab.agentDriving,
      };

      const next = changed(state, tabId, full);

      if (full.url === tab.url && full.title === tab.title) sessions.set(keyOf(next), next);
      else set(next);

      emit(keyOf(next), BrowserTabEvent.cases.Changed.make({ tabId, ...full }));

      return;
    }
  };

  /** Shows the session's Browser at `bounds` of the window that asks, and claims it on its Host. */
  const show = (
    hostKey: string,
    sessionId: SessionId,
    bounds: BrowserBounds,
    surface: Surface = "output"
  ) => {
    stateOf(hostKey, sessionId);
    place(shownAt(places, surface, { hostKey, sessionId }, bounds));
  };

  const hide = (hostKey: string, sessionId: SessionId, surface: Surface = "output") =>
    place(hiddenAt(places, surface, { hostKey, sessionId }));

  const windowsNow = (): ReadonlyArray<BrowserAt> =>
    [...places.windows.values()].map(({ hostKey, sessionId }) => ({ hostKey, sessionId }));

  /** Moves the session's views to the window `places` now says, and tells the main window. */
  const rehome = (key: string, next: Places) => {
    const from = homeOf(key);

    places = next;
    const to = homeOf(key);

    if (from === to) return;

    for (const { tabId } of sessions.get(key)?.tabs ?? [])
      if (created.has(tabId)) deps.views.move(tabId, to);

    place(places);

    for (const listener of windowListeners) listener(windowsNow());
  };

  /** Moves the session's Browser into its own window, or brings that window forward. */
  const popOut = (input: PopOut) => {
    const key = keyAt(input);

    if (places.windows.has(key)) return deps.windows.focus(key);

    stateOf(input.hostKey, input.sessionId);
    deps.windows.open(key, input);
    deps.windows.showing(key, activeOf(key));
    rehome(key, poppedOut(places, input));
  };

  /** The session's window closed, or is about to: its live views go back to the main window first. */
  const windowClosed = (key: string) => rehome(key, broughtBack(places, key));

  const bringBack = (at: BrowserAt) => {
    windowClosed(keyAt(at));
    deps.windows.close(keyAt(at));
  };

  const bringBackWhere = (which: (at: BrowserAt) => boolean) => {
    for (const at of windowsNow()) if (which(at)) bringBack(at);
  };

  /** Brings a popped-out session's window forward; false when its Browser is in Output. */
  const focusWindow = (at: BrowserAt) => {
    const out = places.windows.has(keyAt(at));

    if (out) deps.windows.focus(keyAt(at));

    return out;
  };

  /** Closes archived sessions' tabs and forgets them. */
  const forget = (hostKey: string, sessionIds: ReadonlyArray<SessionId>) => {
    for (const sessionId of sessionIds) {
      const key = sessionKey(hostKey, sessionId);
      const state = sessions.get(key);

      bringBack({ hostKey, sessionId });

      for (const tab of state?.tabs ?? [])
        if (created.delete(tab.tabId)) deps.views.destroy(tab.tabId);
      sessions.delete(key);
      hide(hostKey, sessionId);

      if (state !== undefined || keptSessions.some((s) => keyOf(s) === key)) {
        keptSessions = remembered(keptSessions, key, null);
        deps.save(keptSessions);
      }

      for (const tab of state?.tabs ?? [])
        emit(key, BrowserTabEvent.cases.Closed.make({ tabId: tab.tabId }));
    }
  };

  const subscribe = (hostKey: string, sessionId: SessionId, listener: Listener) => {
    const key = sessionKey(hostKey, sessionId);
    const state = stateOf(hostKey, sessionId);
    const group = listeners.get(key) ?? new Set();

    listeners.set(key, group.add(listener));
    listener(
      BrowserTabEvent.cases.Snapshot.make({
        tabs: state?.tabs ?? [],
        activeTabId: state?.active ?? null,
      })
    );

    return () => {
      group.delete(listener);

      if (group.size === 0) listeners.delete(key);
    };
  };

  /** The session's tab that owns a view, for the view's own events (popups). */
  const sessionOfTab = (tabId: BrowserTabId) => {
    for (const state of sessions.values()) if (findTab(state, tabId) !== null) return state;

    return null;
  };

  /** Sessions mid-Turn, by `sessionKey`: only their tabs can be an agent's (`setWorking`). */
  let working = new Set<string>();

  /** An agent drives a tab only during its session's Turn; a Turn's end clears it. */
  const setAgentDriving = (tabId: BrowserTabId, agentDriving: boolean) => {
    const state = sessionOfTab(tabId);
    const tab = state === null ? null : findTab(state, tabId);

    if (state === null || tab === null || tab.agentDriving === agentDriving) return;

    if (agentDriving && !working.has(keyOf(state))) return;
    tabChanged(tabId, { agentDriving });
  };

  /** The sessions mid-Turn now; tabs of a session whose Turn ended stop being driven. */
  const setWorking = (now: ReadonlyArray<{ hostKey: string; sessionId: SessionId }>) => {
    const next = new Set(now.map(({ hostKey, sessionId }) => sessionKey(hostKey, sessionId)));
    const ended = [...working].filter((key) => !next.has(key));

    working = next;

    for (const key of ended)
      for (const tab of sessions.get(key)?.tabs ?? [])
        if (tab.agentDriving) tabChanged(tab.tabId, { agentDriving: false });
  };

  /** The tab's id once its view exists, when it is in the named session. */
  const viewOf = (hostKey: string, sessionId: SessionId, tabId: BrowserTabId) => {
    const { state, tab } = owned(hostKey, sessionId, tabId);

    ensureView(state, tab);

    return tab.tabId;
  };

  const navigate = (hostKey: string, sessionId: SessionId, tabId: BrowserTabId, input: string) => {
    const url = urlFromInput(input);

    if (url === null) throw new BrowserRefused(`A tab can't open ${input}`);
    deps.views.load(viewOf(hostKey, sessionId, tabId), url);
  };

  return {
    openTab,
    closeTab,
    navigate,
    back: (hostKey: string, sessionId: SessionId, tabId: BrowserTabId) =>
      deps.views.back(viewOf(hostKey, sessionId, tabId)),
    forward: (hostKey: string, sessionId: SessionId, tabId: BrowserTabId) =>
      deps.views.forward(viewOf(hostKey, sessionId, tabId)),
    reload: (hostKey: string, sessionId: SessionId, tabId: BrowserTabId, ignoreCache: boolean) =>
      deps.views.reload(viewOf(hostKey, sessionId, tabId), ignoreCache),
    devtools: (hostKey: string, sessionId: SessionId, tabId: BrowserTabId, open: boolean) =>
      deps.views.devtools(viewOf(hostKey, sessionId, tabId), open),
    pick: (hostKey: string, sessionId: SessionId, tabId: BrowserTabId) =>
      deps.views.pick(viewOf(hostKey, sessionId, tabId)),
    cancelPick: (hostKey: string, sessionId: SessionId, tabId: BrowserTabId) =>
      deps.views.cancelPick(viewOf(hostKey, sessionId, tabId)),
    activateTab,
    tabChanged,
    show,
    hide,
    popOut,
    bringBack,
    /** A removed Host's sessions leave their windows; an exiting app closes them all. */
    bringBackWhere,
    windowClosed,
    windowVisible: (key: string, visible: boolean) => place(windowVisible(places, key, visible)),
    focusWindow,
    /** The main window's renderer went (a reload, a crash): nothing of Output is on screen. */
    outputGone: () => place({ ...places, output: null }),
    subscribeWindows: (listener: (windows: ReadonlyArray<BrowserAt>) => void) => {
      windowListeners.add(listener);
      listener(windowsNow());

      return () => void windowListeners.delete(listener);
    },
    forget,
    subscribe,
    sessionOfTab,
    sessionTabs: (hostKey: string, sessionId: SessionId) => {
      const state = stateOf(hostKey, sessionId);

      return { tabs: state?.tabs ?? [], activeTabId: state?.active ?? null };
    },
    setAgentDriving,
    setWorking,
    workspaceOf: (hostKey: string, sessionId: SessionId) =>
      stateOf(hostKey, sessionId)?.workspaceId ?? null,
  };
};

export type Registry = ReturnType<typeof createRegistry>;
