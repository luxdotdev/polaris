/**
 * When a change to a Workspace's file tabs means "show a file" (04-10): a diff or log tab shown
 * over the files gives way only then, never for a background close, a pin or a lock.
 */
import { activeTabId, type Tab, type TabSet } from "../../model/tabs.ts";

const sameTab = (a: Tab, b: Tab | undefined) =>
  b !== undefined &&
  a.path === b.path &&
  a.view === b.view &&
  a.preview === b.preview &&
  a.locked === b.locked;

/**
 * True for an open, a pick or a cycle (the active file changed without a tab closing), and for
 * a reopen of the active file (a new set equal to the old one).
 */
export const showsFile = (before: TabSet | undefined, after: TabSet | undefined): boolean => {
  if (after === undefined || after === before || after.tabs.length === 0) return false;
  const was = before?.tabs ?? [];

  if (after.tabs.length < was.length) return false;

  if (before === undefined || activeTabId(after) !== activeTabId(before)) return true;

  return after.tabs.length === was.length && after.tabs.every((tab, i) => sameTab(tab, was[i]));
};
