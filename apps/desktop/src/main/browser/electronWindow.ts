/** A popped-out Browser's window in Electron (ADR 0169), and what the main window's end means for one. */
import type { BrowserWindow, WebContents } from "electron";
import type { BrowserAt } from "../../shared/browserContract.ts";
import { focusWindow } from "../notifications/focus.ts";
import { createPopoutWindow, type PopoutWindowInput } from "../window.ts";
import { bindWindow } from "./limit.ts";
import type { PopOut, Registry } from "./registry.ts";
import type { KeyPress } from "./windowKeys.ts";
import type { NativeEvents, NativeWindow } from "./windows.ts";

export interface ElectronWindow extends NativeWindow {
  readonly win: BrowserWindow;
}

export interface OpenWindowDeps {
  /** How the app opens one now: its page, the preload, the place saved from the last. */
  readonly input: () => Omit<PopoutWindowInput, "title" | "others">;
  /** Records the window's crashes, as the main window's are. */
  readonly watch: (contents: WebContents) => void;
}

/** A page's main frame is going, or its process has. */
const whenPageGoes = (contents: WebContents, gone: () => void) =>
  contents.on("did-start-navigation", (details) => {
    if (details.isMainFrame && !details.isSameDocument) gone();
  });

export const openElectronWindow = (
  deps: OpenWindowDeps,
  {
    at,
    title,
    others,
    onKey,
  }: {
    readonly at: PopOut;
    readonly title: string;
    readonly others: number;
    readonly onKey: (press: KeyPress) => boolean;
  },
  events: NativeEvents
): ElectronWindow => {
  const input = deps.input();
  const { win, flush } = createPopoutWindow({ ...input, title, others });
  const contents = win.webContents;

  // Before its page runs, so no request of its own can arrive unbound.
  bindWindow(contents, { hostKey: at.hostKey, sessionId: at.sessionId });
  deps.watch(contents);
  whenPageGoes(contents, events.loading);
  contents.on("render-process-gone", events.crashed);
  contents.on("before-input-event", (event, press) => {
    if (onKey(press)) event.preventDefault();
  });

  win.on("show", () => events.visible(true));
  win.on("restore", () => events.visible(true));
  win.on("hide", () => events.visible(false));
  win.on("minimize", () => events.visible(false));

  win.on("close", () => {
    events.closed();
    // The page is out already; a hung bar must not keep an empty window open.
    setImmediate(() => {
      if (!win.isDestroyed()) win.destroy();
    });
  });
  win.on("closed", events.closed);

  return {
    win,
    focus: () => {
      if (input.show) focusWindow(win);
    },
    focusBar: () => contents.focus(),
    close: () => {
      if (win.isDestroyed()) return;
      flush();
      win.destroy();
    },
    setTitle: (next) => {
      if (!win.isDestroyed()) win.setTitle(next);
    },
  };
};

/** The main window's page went: nothing of Output shows. The window itself went: none is left out. */
export const followMainWindow = (
  win: BrowserWindow,
  browsers: Pick<Registry, "outputGone" | "bringBackWhere">
) => {
  whenPageGoes(win.webContents, browsers.outputGone);
  win.webContents.on("render-process-gone", browsers.outputGone);
  win.on("closed", () => browsers.bringBackWhere((_at: BrowserAt) => true));
};
