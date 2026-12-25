/**
 * The windows and views of a real registry (ADR 0170) with no Electron: which live window each
 * view is attached to, what is on screen, and window events that land when the test says so.
 */
import type { SessionId, WorkspaceId } from "@polaris/protocol";
import type { Appearance } from "../../shared/api.ts";
import type { BrowserAbout, BrowserAt, BrowserTabId } from "../../shared/browserContract.ts";
import { keyAt } from "./places.ts";
import { createRegistry, type Hosting, type RegistryDeps, type ViewHost } from "./registry.ts";
import type { KeptSession } from "./tabs.ts";
import { browserWindows, type NativeEvents, type NativeWindow } from "./windows.ts";

/** One made window: a popped-out session's, or the main one (`session` null). */
export interface FakeWindow {
  readonly session: string | null;
  alive: boolean;
  title: string;
  focused: number;
}

interface FakeNative extends NativeWindow {
  readonly win: FakeWindow;
  readonly events: NativeEvents;
}

interface FakeView {
  /** The window it is attached to; null once that is gone, which loses the page. */
  on: FakeWindow | null;
  visible: boolean;
}

export const ABOUT: BrowserAbout = {
  sessionTitle: "Fix the login form",
  harness: "claude-code",
  hostLabel: "Vega Studio",
  canAttach: true,
};

// SAFETY: no test here reads the appearance; the windows only pass it on.
const APPEARANCE = {} as Appearance;

export interface ScreenInput {
  readonly workspaceOf: RegistryDeps["workspaceOf"];
  readonly kept?: ReadonlyArray<KeptSession>;
  readonly save?: RegistryDeps["save"];
  readonly onCreate?: (url: string, place: { hostKey: string; workspaceId: WorkspaceId }) => void;
  readonly onPick?: (tabId: BrowserTabId) => void;
  readonly hosting?: Hosting;
}

export const fakeScreen = (input: ScreenInput) => {
  const main: FakeWindow = { session: null, alive: true, title: "Polaris", focused: 0 };
  const windows: Array<FakeWindow> = [main];
  const views = new Map<BrowserTabId, FakeView>();
  /** Window events Electron has yet to deliver, oldest first. */
  const late: Array<() => void> = [];
  const claims = new Set<string>();
  let next = 0;
  let registry: ReturnType<typeof createRegistry> | null = null;

  const destroy = (win: FakeWindow) => {
    win.alive = false;

    for (const view of views.values()) if (view.on === win) view.on = null;
  };

  const native = browserWindows<FakeNative>({
    appearance: () => APPEARANCE,
    open: (at, { title }, events) => {
      const win: FakeWindow = { session: keyAt(at), alive: true, title, focused: 0 };

      windows.push(win);

      return {
        win,
        events,
        focus: () => void win.focused++,
        focusBar: () => {},
        close: () => {
          destroy(win);
          late.push(events.closed);
        },
        setTitle: (now) => {
          win.title = now;
        },
      };
    },
    on: {
      closed: (key) => registry?.windowClosed(key),
      visible: (key, visible) => registry?.windowVisible(key, visible),
      crashed: (at) => registry?.bringBack(at),
      loading: (at) => registry?.hide(at.hostKey, at.sessionId, "window"),
    },
  });

  const attach = (tabId: BrowserTabId, home: string | null) => {
    const win = home === null ? main : (native.nativeOf(home)?.win ?? null);

    views.set(tabId, { on: win?.alive === true ? win : null, visible: false });
  };

  const host: ViewHost = {
    create: (tab, place, home) => {
      input.onCreate?.(tab.url, place);
      attach(tab.tabId, home);
    },
    move: attach,
    load: () => {},
    back: () => {},
    forward: () => {},
    reload: () => {},
    devtools: () => {},
    pick: (tabId) => {
      input.onPick?.(tabId);

      return Promise.resolve(null);
    },
    cancelPick: () => {},
    show: (tabs) => {
      for (const [tabId, view] of views) view.visible = (tabs.get(tabId)?.width ?? 0) > 0;
    },
    destroy: (tabId) => void views.delete(tabId),
  };

  registry = createRegistry({
    views: host,
    windows: native.host,
    hosting: {
      claim: (hostKey, sessionId) => {
        claims.add(keyAt({ hostKey, sessionId }));
        input.hosting?.claim(hostKey, sessionId);
      },
      release: (hostKey, sessionId) => {
        claims.delete(keyAt({ hostKey, sessionId }));
        input.hosting?.release(hostKey, sessionId);
      },
    },
    kept: input.kept ?? [],
    save: input.save ?? (() => {}),
    // SAFETY: test ids.
    nextId: () => `tab-${++next}` as BrowserTabId,
    workspaceOf: input.workspaceOf,
  });

  /** The user closes the window: Electron says so, then destroys it, then says it is gone. */
  const userCloses = (at: BrowserAt) => {
    const open = native.nativeOf(keyAt(at));

    if (open === null) return;
    open.events.closed();
    destroy(open.win);
    late.push(open.events.closed);
  };

  return {
    registry,
    native,
    main,
    /** Every window still open, the main one first. */
    open: () => windows.filter((win) => win.alive),
    views,
    claims,
    late,
    windowOf: (at: BrowserAt) => native.nativeOf(keyAt(at))?.win ?? null,
    eventsOf: (at: BrowserAt) => native.nativeOf(keyAt(at))?.events ?? null,
    userCloses,
    popOut: (at: BrowserAt, workspaceId: WorkspaceId) =>
      registry.popOut({ ...at, workspaceId, about: ABOUT }),
    /** The tabs drawn in a window. */
    drawn: (win: FakeWindow | null) =>
      [...views].flatMap(([tabId, view]) =>
        view.on !== null && view.on === win && view.visible ? [tabId] : []
      ),
  };
};

export type FakeScreen = ReturnType<typeof fakeScreen>;

// SAFETY: test ids; the brands only mark where they came from.
export const sid = (id: string) => id as SessionId;

// SAFETY: test ids.
export const wid = (id: string) => id as WorkspaceId;
