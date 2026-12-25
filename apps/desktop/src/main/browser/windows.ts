/**
 * The windows of popped-out Browsers (ADR 0170), one per session: what each is told (its session,
 * the appearance, bar keys), its title, and whose events count. A window that was closed or
 * replaced says nothing more, however late its events come.
 */
import type {
  BrowserAbout,
  BrowserAt,
  BrowserBarKey,
  BrowserTab,
  BrowserWindowView,
} from "../../shared/browserContract.ts";
import type { Appearance } from "../../shared/api.ts";
import { keyAt } from "./places.ts";
import type { PopOut, WindowHost } from "./registry.ts";

/** One native window: Electron in the app (`electronWindow.ts`), a fake in tests. */
export interface NativeWindow {
  /** Brings it forward, restored if minimized. */
  readonly focus: () => void;
  /** The keyboard goes to its bar, not the page. */
  readonly focusBar: () => void;
  /** Destroys it; its renderer isn't asked. */
  readonly close: () => void;
  readonly setTitle: (title: string) => void;
}

/** What a native window reports, at any time, even after it is gone. */
export interface NativeEvents {
  /** It is about to close, or has. */
  readonly closed: () => void;
  readonly visible: (visible: boolean) => void;
  /** Its renderer crashed: the bar is gone, so the Browser goes back to Output. */
  readonly crashed: () => void;
  /** Its renderer began loading its page: nothing is laid out until it says so again. */
  readonly loading: () => void;
}

export interface BrowserWindowsDeps<N extends NativeWindow> {
  readonly open: (
    input: PopOut,
    now: { readonly title: string; readonly others: number },
    events: NativeEvents
  ) => N;
  readonly appearance: () => Appearance;
  readonly on: {
    readonly closed: (key: string) => void;
    readonly visible: (key: string, visible: boolean) => void;
    readonly crashed: (at: BrowserAt) => void;
    readonly loading: (at: BrowserAt) => void;
  };
}

type Page = Pick<BrowserTab, "title" | "url"> | null;

type Listener = (view: BrowserWindowView) => void;

interface Open<N extends NativeWindow = NativeWindow> {
  readonly native: N;
  readonly input: PopOut;
  about: BrowserAbout;
  barKey: BrowserBarKey | null;
  readonly listeners: Set<Listener>;
  page: Page;
}

/** The native title: the page, then the session. */
export const windowTitle = (page: Page, sessionTitle: string) => {
  const title = page?.title?.trim() ?? "";
  const shown = title === "" ? (page?.url ?? "").replace(/^https?:\/\//, "") : title;

  return shown === "" || shown === "about:blank" ? sessionTitle : `${shown} — ${sessionTitle}`;
};

export const browserWindows = <N extends NativeWindow>(deps: BrowserWindowsDeps<N>) => {
  const windows = new Map<string, Open<N>>();

  const viewOf = ({ input, about, barKey }: Open): BrowserWindowView => ({
    hostKey: input.hostKey,
    workspaceId: input.workspaceId,
    sessionId: input.sessionId,
    about,
    appearance: deps.appearance(),
    barKey,
  });

  const tell = (open: Open) => {
    for (const listener of open.listeners) listener(viewOf(open));
  };

  const retitle = (open: Open) =>
    open.native.setTitle(windowTitle(open.page, open.about.sessionTitle));

  const host: WindowHost = {
    open: (key, input) => {
      /** Only while this window is the session's own. */
      const mine = (use: () => void) => () => {
        if (windows.get(key) === open) use();
      };

      const native = deps.open(
        input,
        { title: windowTitle(null, input.about.sessionTitle), others: windows.size },
        {
          closed: mine(() => {
            windows.delete(key);
            deps.on.closed(key);
          }),
          visible: (visible) => mine(() => deps.on.visible(key, visible))(),
          crashed: mine(() => deps.on.crashed(input)),
          loading: mine(() => deps.on.loading(input)),
        }
      );

      const open: Open<N> = {
        native,
        input,
        about: input.about,
        barKey: null,
        listeners: new Set(),
        page: null,
      };

      windows.set(key, open);
    },
    focus: (key) => windows.get(key)?.native.focus(),
    close: (key) => {
      const open = windows.get(key);

      windows.delete(key);
      open?.native.close();
    },
    showing: (key, page) => {
      const open = windows.get(key);

      if (open === undefined || (open.page?.title === page?.title && open.page?.url === page?.url))
        return;
      open.page = page;
      retitle(open);
    },
  };

  return {
    host,
    /** The session's native window, while its Browser is out. */
    nativeOf: (key: string) => windows.get(key)?.native ?? null,
    describe: (at: BrowserAt, about: BrowserAbout) => {
      const open = windows.get(keyAt(at));

      if (open === undefined) return;
      open.about = about;
      retitle(open);
      tell(open);
    },
    /** A key the bar acts on, pressed anywhere in the window. */
    press: (at: BrowserAt, key: BrowserBarKey["key"]) => {
      const open = windows.get(keyAt(at));

      if (open === undefined) return;
      open.barKey = { press: (open.barKey?.press ?? 0) + 1, key };
      open.native.focusBar();
      tell(open);
    },
    /** The appearance changed. */
    appearanceChanged: () => windows.forEach(tell),
    subscribe: (at: BrowserAt, listener: Listener) => {
      const open = windows.get(keyAt(at));

      if (open === undefined) return () => {};

      open.listeners.add(listener);
      listener(viewOf(open));

      return () => void open.listeners.delete(listener);
    },
  };
};
