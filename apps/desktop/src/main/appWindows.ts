/**
 * The app's own windows: every one but a popped-out Browser's (ADR 0170), which hears no app
 * events and never answers for the app, so a broadcast or a quit can't wait on one.
 */
import { BrowserWindow } from "electron";
import { type AppEvent, CHANNELS } from "../shared/api.ts";

const popouts = new WeakSet<BrowserWindow>();

/** Marks a window as a popped-out Browser's, as it is made. */
export const markPopout = (win: BrowserWindow) => void popouts.add(win);

export const isPopout = (win: BrowserWindow) => popouts.has(win);

export const appWindows = () =>
  BrowserWindow.getAllWindows().filter((win) => !win.isDestroyed() && !popouts.has(win));

/** The focused app window, else the first (a hidden one, in smoke runs, is never focused). */
export const appWindow = (): BrowserWindow | null => {
  const windows = appWindows();

  return windows.find((win) => win.isFocused()) ?? windows[0] ?? null;
};

export const broadcast = (event: AppEvent) => {
  for (const win of appWindows()) win.webContents.send(CHANNELS.app, event);
};
