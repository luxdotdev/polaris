/**
 * When a change to a Workspace's file tabs means "show a file" (04-10): a diff or log tab shown
 * over the files gives way only then, never for a background close, a pin or a lock.
 */
import type { TabSet } from "../../model/tabs.ts";

/**
 * True when the change was marked as showing a file (`showing`: an open, a reopen, a pick or a
 * cycle), or when a Workspace's tabs first appear.
 */
export const showsFile = (before: TabSet | undefined, after: TabSet | undefined): boolean => {
  if (after === undefined || after === before || after.tabs.length === 0) return false;

  return before === undefined || (after.shown ?? 0) !== (before.shown ?? 0);
};
