/**
 * The app's windows, the main one and popped-out Browsers' (ADR 0169), opened one way: the
 * platform's title bar (chrome.ts), hardened web preferences, and no navigation away from the page.
 */
import {
  BrowserWindow,
  type BrowserWindowConstructorOptions,
  nativeTheme,
  type Rectangle,
  screen,
  shell,
} from "electron";
import { Option } from "effect";
import { type ClientPlatform, clientPlatform, PLATFORM_ARG } from "../shared/platform.ts";
import { FRAME_WEB_PREFERENCES, subframeMayLoad } from "./frames.ts";
import { markPopout } from "./appWindows.ts";
import {
  BROWSER_BAR_HEIGHT,
  browserChromeOptions,
  chromeOptions,
  menuKeys,
  TITLE_BAR_HEIGHT,
  titleBarOverlay,
  WM_ENTERMENULOOP,
} from "./chrome.ts";
import { popupAppMenu } from "./menu.ts";
import { externalWindowOpenHandler } from "./externalLinks.ts";
import {
  placeWindow,
  type Placement,
  type WindowSize,
  type WindowState,
} from "./windowPlacement.ts";

export interface AppWindowInput {
  readonly url: string;
  readonly preload: string;
  /** Pages the window itself may go to. */
  readonly trusted: (url: string) => boolean;
  /** Smoke tests and benchmarks keep the window hidden. */
  readonly show: boolean;
  /** Linux's window list and dock take the icon from the window; macOS uses the bundle's. */
  readonly icon: string | null;
  /** The window's state from the last run, if settings held a valid one. */
  readonly savedState: Option.Option<WindowState>;
  readonly saveState: (state: WindowState) => void;
}

/** What sets one kind of window apart; everything that protects it is the same for all. */
interface WindowKind {
  readonly title: string;
  readonly defaults: WindowSize;
  readonly min: WindowSize;
  readonly barHeight: number;
  readonly chrome: (platform: ClientPlatform, dark: boolean) => BrowserWindowConstructorOptions;
  readonly spellcheck: boolean;
}

const MAIN: WindowKind = {
  title: "Polaris",
  defaults: { width: 1440, height: 900 },
  min: { width: 760, height: 480 },
  barHeight: TITLE_BAR_HEIGHT,
  chrome: chromeOptions,
  // Only the composer opts in (index.html turns it off at the root); Linux would fetch Hunspell dictionaries.
  spellcheck: clientPlatform() !== "linux",
};

const BROWSER: Omit<WindowKind, "title"> = {
  defaults: { width: 1280, height: 860 },
  min: { width: 480, height: 360 },
  barHeight: BROWSER_BAR_HEIGHT,
  chrome: browserChromeOptions,
  spellcheck: false,
};

/** How far each popped-out window opens from the last, so none hides another. */
const CASCADE = 24;

const SAVE_DELAY_MS = 500;

const currentPlacement = (
  saved: Option.Option<WindowState>,
  { defaults, min }: WindowKind
): Placement =>
  placeWindow({
    saved,
    displays: screen.getAllDisplays(),
    primary: screen.getPrimaryDisplay(),
    defaults,
    min,
  });

const wholePixels = (rect: Rectangle): Rectangle => ({
  x: Math.round(rect.x),
  y: Math.round(rect.y),
  width: Math.round(rect.width),
  height: Math.round(rect.height),
});

/** Saves on every change (moves and resizes debounced) and on close; returns a save for now. */
const trackState = (win: BrowserWindow, initial: Placement, save: (s: WindowState) => void) => {
  let normal = initial.bounds;

  let timer: ReturnType<typeof setTimeout> | null = null;

  const cancel = () => {
    if (timer !== null) clearTimeout(timer);

    timer = null;
  };

  const flush = () => {
    cancel();

    if (win.isDestroyed()) return;

    const fullScreen = win.isFullScreen();

    // Full screen reports the screen's bounds; keep the last normal ones instead.
    if (!fullScreen) normal = wholePixels(win.getNormalBounds());

    save({
      bounds: normal,
      displayId: screen.getDisplayMatching(normal).id,
      maximized: win.isMaximized(),
      fullScreen,
    });
  };

  const later = () => {
    cancel();
    timer = setTimeout(flush, SAVE_DELAY_MS);
  };

  win.on("resize", later);
  win.on("move", later);
  win.on("maximize", flush);
  win.on("unmaximize", flush);
  win.on("enter-full-screen", flush);
  win.on("leave-full-screen", flush);
  win.on("close", flush);

  return flush;
};

/** DESIGN.md `bg-dark` / `bg-light`, so the first frame matches the theme. */
export const windowBackground = () => (nativeTheme.shouldUseDarkColors ? "#1A1B1D" : "#FBFBFC");

/** Opens a window with the limits every app window has; `flush` saves its place now. */
const openWindow = (input: AppWindowInput, kind: WindowKind) => {
  const { url, preload, trusted, show, icon } = input;
  const platform = clientPlatform();
  const placement = currentPlacement(input.savedState, kind);

  const win = new BrowserWindow({
    ...placement.bounds,
    minWidth: kind.min.width,
    minHeight: kind.min.height,
    show: false,
    title: kind.title,
    backgroundColor: windowBackground(),
    ...kind.chrome(platform, nativeTheme.shouldUseDarkColors),
    webPreferences: {
      preload,
      ...FRAME_WEB_PREFERENCES,
      spellcheck: kind.spellcheck,
      v8CacheOptions: "bypassHeatCheck",
      additionalArguments: [`${PLATFORM_ARG}${platform}`],
    },
  });

  let flush = () => {};

  if (platform === "linux" && icon !== null) win.setIcon(icon);

  // The menu bar stays hidden: the main window drops the app menu from its lockup instead.
  if (platform === "win32") win.setMenuBarVisibility(false);

  // A Visualization frame's sandbox has no `allow-popups`, so it never reaches this.
  win.webContents.setWindowOpenHandler(externalWindowOpenHandler((url) => shell.openExternal(url)));
  win.webContents.on("will-navigate", (event, target) => {
    if (!trusted(target)) event.preventDefault();
  });
  // The preload disables WebRTC in every realm; this policy additionally blocks direct UDP.
  win.webContents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
  // `will-navigate` sees the main frame only; a Visualization frame never leaves its document.
  win.webContents.on("will-frame-navigate", (event) => {
    if (!event.isMainFrame && !subframeMayLoad(event.url)) event.preventDefault();
  });

  // Appearance changes set themeSource, which lands here: the overlay follows the bar.
  const retheme = () => {
    if (win.isDestroyed()) return;
    win.setBackgroundColor(windowBackground());

    if (platform === "win32")
      win.setTitleBarOverlay(titleBarOverlay(nativeTheme.shouldUseDarkColors, kind.barHeight));
  };

  nativeTheme.on("updated", retheme);
  win.once("closed", () => nativeTheme.off("updated", retheme));

  // Smoke runs and benchmarks stay hidden, and leave the saved state alone.
  if (show) {
    win.once("ready-to-show", () => {
      // maximize() shows a hidden window itself, so it waits for the first paint too.
      if (placement.maximized) win.maximize();

      win.show();

      if (placement.fullScreen) win.setFullScreen(true);

      flush = trackState(win, placement, input.saveState);
    });
  }

  void win.loadURL(url);

  return { win, flush: () => flush() };
};

/** Windows: F10 or a lone Alt drops the app menu from the main window's lockup. */
const dropMenuOnKeys = (win: BrowserWindow) => {
  const keys = menuKeys();

  win.webContents.on("before-input-event", (event, input) => {
    if (!keys.opens(input)) return;
    event.preventDefault();
    popupAppMenu(win);
  });
  win.on("blur", keys.reset);
  win.hookWindowMessage(WM_ENTERMENULOOP, keys.reset);
};

export const createMainWindow = (input: AppWindowInput) => {
  const { win } = openWindow(input, MAIN);

  if (clientPlatform() === "win32") dropMenuOnKeys(win);

  return win;
};

const cascaded = (saved: Option.Option<WindowState>, step: number) =>
  Option.map(saved, (state) => ({
    ...state,
    bounds: {
      ...state.bounds,
      x: state.bounds.x + step * CASCADE,
      y: state.bounds.y + step * CASCADE,
    },
  }));

export interface PopoutWindowInput extends Omit<AppWindowInput, "trusted"> {
  readonly title: string;
  /** How many popped-out windows are open already. */
  readonly others: number;
}

/** A popped-out Browser's window: it goes to no page but its own, and main names it. */
export const createPopoutWindow = ({ title, others, ...input }: PopoutWindowInput) => {
  const opened = openWindow(
    {
      ...input,
      trusted: (target) => target === input.url,
      savedState: cascaded(input.savedState, others),
    },
    { ...BROWSER, title }
  );

  markPopout(opened.win);
  opened.win.on("page-title-updated", (event) => event.preventDefault());

  return opened;
};
