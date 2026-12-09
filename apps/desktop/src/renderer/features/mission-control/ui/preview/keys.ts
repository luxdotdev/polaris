/**
 * The preview's ⌘↵: Answer on a Lead with a pending question, Approve on a Claim handed up. The
 * card's key handler runs it before its own ⌘↵ (open in Review), which stays the fallback.
 */
import { useEffect } from "react";

let primary: (() => void) | null = null;

/** Runs the shown preview's primary action; false when it has none. */
export const runPreviewPrimary = (): boolean => {
  if (primary === null) return false;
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
