/**
 * The preview's ⌘↵: Answer on a Lead with a pending question, Approve on a Claim handed up. The
 * card's key handler runs it before its own ⌘↵ (open in Review), which stays the fallback.
 */
import { type RefObject, useEffect } from "react";

let primary: (() => void) | null = null;

let shown = false;

/** Runs the shown preview's primary action; false when it has none or the pane is hidden. */
export const runPreviewPrimary = (): boolean => {
  if (!shown || primary === null) return false;
  primary();

  return true;
};

/** Binds ⌘↵ to `action` while this preview is shown; null binds nothing. */
export const usePreviewPrimary = (action: (() => void) | null) => {
  useEffect(() => {
    if (action === null) return;
    primary = action;

    return () => {
      if (primary === action) primary = null;
    };
  }, [action]);
};

/** Whether the pane takes ⌘↵: only while it has a width, never hidden on a narrow card. */
export const setPreviewShown = (next: boolean) => {
  shown = next;
};

/** Tracks the pane's box: CSS hides it below 840px, and a hidden pane never acts on ⌘↵. */
export const usePreviewShown = (pane: RefObject<HTMLElement | null>) => {
  useEffect(() => {
    const element = pane.current;

    if (element === null) return;
    setPreviewShown(element.getBoundingClientRect().width > 0);

    const observer = new ResizeObserver((entries) => {
      const box = entries.at(-1)?.contentRect;

      if (box !== undefined) setPreviewShown(box.width > 0);
    });

    observer.observe(element);

    return () => {
      observer.disconnect();
      setPreviewShown(false);
    };
  }, [pane]);
};
