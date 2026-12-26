/**
 * Agent Sessions' Browsers in main (ENG-615, ADR 0092): the registry of tabs, their Electron
 * views, claims on the Host when one is shown, and the `browser.*` IPC handlers and feed.
 */
import type { SessionId, WorkspaceId } from "@polaris/protocol";
import { randomUUID } from "node:crypto";
import { Effect, Option, Predicate, Stream } from "effect";
import type { Appearance } from "../../shared/api.ts";
import type {
  BrowserAbout,
  BrowserAt,
  BrowserPicked,
  BrowserTabId,
} from "../../shared/browserContract.ts";
import { appWindow, broadcast } from "../appWindows.ts";
import { type ClientRuntime, HostDirectory } from "../hosts.ts";
import { type OpenWindowDeps, openElectronWindow } from "./electronWindow.ts";
import { openKeptTabs } from "./keptFile.ts";
import { queueByKey } from "./order.ts";
import { keyAt } from "./places.ts";
import { createRegistry, type Hosting, type Registry } from "./registry.ts";
import { electronViews } from "./views.ts";
import { type KeyPress, windowKeyOf } from "./windowKeys.ts";
import { browserWindows } from "./windows.ts";

export { BrowserRefused, type OpenTab, type Registry } from "./registry.ts";

export { allowedUrl, isHostAddress, isHostAddressName, urlFromInput } from "./navigation.ts";

export { browserPartition } from "./views.ts";

export { browserHandlers, browserOpeners } from "./ipc.ts";

export { followMainWindow } from "./electronWindow.ts";

export { limitOf } from "./limit.ts";

export interface BrowsersInput {
  readonly runtime: ClientRuntime;
  readonly userData: string;
  /** How a popped-out session's window opens (ADR 0170). */
  readonly popout: OpenWindowDeps;
  readonly appearance: () => Appearance;
  /** H's partition setup (`configureBrowserSession`); none leaves the partition as Electron makes it. */
  readonly configureSession?: (
    hostKey: string,
    workspaceId: WorkspaceId,
    partition: Electron.Session
  ) => Promise<void>;
}

const live = (hostKey: string) =>
  HostDirectory.use((dir) => dir.connection(hostKey)).pipe(Effect.flatMap((c) => c.session));

/**
 * Claims follow the Browser on screen, one Host's in the order asked, so the last shown wins;
 * a Daemon without `browser.host` refuses, which is fine.
 */
const hostingOn = (runtime: ClientRuntime): Hosting => {
  const queue = queueByKey<string>((cause) => console.debug("[browser] claim refused", cause));

  const call = (
    hostKey: string,
    method: "browser.claim" | "browser.release",
    sessionId: SessionId
  ) =>
    void queue(hostKey, () =>
      runtime.runPromise(live(hostKey).pipe(Effect.flatMap((s) => s.client[method]({ sessionId }))))
    );

  return {
    claim: (hostKey, sessionId) => call(hostKey, "browser.claim", sessionId),
    release: (hostKey, sessionId) => call(hostKey, "browser.release", sessionId),
  };
};

/** The session's Workspace, from its snapshot on the Host. */
const workspaceOn =
  (runtime: ClientRuntime) =>
  (hostKey: string, sessionId: SessionId): Promise<WorkspaceId | null> =>
    runtime.runPromise(
      HostDirectory.use((dir) => dir.connection(hostKey)).pipe(
        // A session feed opens with its Snapshot.
        Effect.flatMap((c) => Stream.runHead(c.subscribeSession(sessionId, { turnLimit: 0 }))),
        Effect.map((first) =>
          Option.isSome(first) && Predicate.isTagged(first.value, "Snapshot")
            ? first.value.session.workspaceId
            : null
        ),
        Effect.orElseSucceed(() => null)
      )
    );

export const createBrowsers = (input: BrowsersInput) => {
  const file = openKeptTabs(input.userData);
  const prefix = randomUUID().slice(0, 8);
  let counter = 0;
  let registry: Registry | null = null;

  /** A key pressed in a popped-out window, over its bar or its page; true when it took it. */
  const pressed = (at: BrowserAt, press: KeyPress) => {
    const key = windowKeyOf(press, process.platform === "darwin");
    const { hostKey, sessionId } = at;
    const tabId = registry?.sessionTabs(hostKey, sessionId).activeTabId ?? null;

    if (key === null || registry === null) return false;

    if (key === "close") registry.bringBack(at);
    else if (key === "address" || key === "newTab") windows.press(at, key);
    else if (tabId === null) return true;
    else if (key === "back" || key === "forward") registry[key](hostKey, sessionId, tabId);
    else registry.reload(hostKey, sessionId, tabId, key === "hardReload");

    return true;
  };

  const windows = browserWindows({
    appearance: input.appearance,
    open: (at, now, events) =>
      openElectronWindow(
        input.popout,
        { at, ...now, onKey: (press) => pressed(at, press) },
        events
      ),
    on: {
      closed: (key) => registry?.windowClosed(key),
      visible: (key, visible) => registry?.windowVisible(key, visible),
      crashed: (at) => registry?.bringBack(at),
      loading: (at) => registry?.hide(at.hostKey, at.sessionId, "window"),
    },
  });

  const views = electronViews({
    window: (home) => (home === null ? appWindow() : (windows.nativeOf(home)?.win ?? null)),
    configureSession: input.configureSession ?? (() => Promise.resolve()),
    onChange: (tabId, change) => registry?.tabChanged(tabId, change),
    onKey: (tabId, press) => {
      const at = registry?.sessionOfTab(tabId) ?? null;

      return at !== null && windows.nativeOf(keyAt(at)) !== null && pressed(at, press);
    },
    onPopup: (from, url) => {
      const state = registry?.sessionOfTab(from);
      const opener = state?.tabs.find((tab) => tab.tabId === from)?.openedBy;

      if (state == null || opener === undefined) return;
      void registry
        ?.openTab({ ...state, url, openedBy: opener })
        .catch((cause: unknown) => console.warn("[browser] popup refused", cause));
    },
  });

  const created = createRegistry({
    views: views.host,
    windows: windows.host,
    hosting: hostingOn(input.runtime),
    kept: file.read(),
    save: file.save,
    // SAFETY: main mints every tab id, unique for this run.
    nextId: () => `${prefix}-${++counter}` as BrowserTabId,
    workspaceOf: workspaceOn(input.runtime),
  });

  registry = created;

  return {
    ...created,
    contentsOf: views.contentsOf,
    keepDrawing: views.keepDrawing,
    routing: views.routing,
    retireHost: (hostKey: string) => {
      created.bringBackWhere((at) => at.hostKey === hostKey);
      views.retireHost(hostKey);
    },
    describe: (at: BrowserAt, about: BrowserAbout) => windows.describe(at, about),
    appearanceChanged: windows.appearanceChanged,
    subscribeWindow: windows.subscribe,
    /** The main window attaches an element picked in a popped-out one. */
    picked: (picked: BrowserPicked) => broadcast({ kind: "browser-picked", ...picked }),
    flush: file.flush,
  };
};

export type Browsers = ReturnType<typeof createBrowsers>;
