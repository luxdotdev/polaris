/**
 * Where a tab off screen draws while it is captured (ENG-1851): Chromium's capture waits for a
 * frame, which a hidden view, or one in a minimized window, never draws. A window that is never
 * shown draws like any other, so the view sits in one until its captures settle.
 */
import { BaseWindow, type WebContentsView } from "electron";
import type { BrowserTabId } from "../../shared/browserContract.ts";

/** A tab's viewport until a window first lays it out: pages lay out, and captures have a size. */
export const UNSHOWN_BOUNDS = { x: 0, y: 0, width: 1280, height: 800 };

export const captureStage = () => {
  const captures = new Map<BrowserTabId, number>();
  const staged = new Map<BrowserTabId, { win: BaseWindow; view: WebContentsView }>();

  return {
    /** Counts a capture of the tab; the returned release is for that one. */
    begin: (tabId: BrowserTabId) => {
      captures.set(tabId, (captures.get(tabId) ?? 0) + 1);

      return () => {
        const left = (captures.get(tabId) ?? 0) - 1;

        if (left > 0) captures.set(tabId, left);
        else captures.delete(tabId);
      };
    },
    capturing: (tabId: BrowserTabId) => captures.has(tabId),
    /** Draws the view, in no window by now, out of sight at the size it has. */
    raise: (tabId: BrowserTabId, view: WebContentsView) => {
      const { width, height } = view.getBounds();
      const size = width > 0 && height > 0 ? { width, height } : UNSHOWN_BOUNDS;

      const win = new BaseWindow({
        show: false,
        frame: false,
        focusable: false,
        skipTaskbar: true,
        width: size.width,
        height: size.height,
      });

      win.contentView.addChildView(view);
      view.setBounds({ x: 0, y: 0, width: size.width, height: size.height });
      view.setVisible(true);
      staged.set(tabId, { win, view });
    },
    raised: (tabId: BrowserTabId) => staged.has(tabId),
    /** Takes the view off the stage, hidden and in no window; false when it wasn't on it. */
    lower: (tabId: BrowserTabId) => {
      const on = staged.get(tabId);

      if (on === undefined) return false;
      staged.delete(tabId);

      if (!on.view.webContents.isDestroyed()) on.view.setVisible(false);

      if (!on.win.isDestroyed()) {
        on.win.contentView.removeChildView(on.view);
        on.win.destroy();
      }

      return true;
    },
  };
};
