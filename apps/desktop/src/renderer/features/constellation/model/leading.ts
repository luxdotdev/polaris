/**
 * Which of a Lead's Constellations its tab shows (DESIGN.md, Constellation, Selector): the
 * menu's order, the default, and the user's pick when it still applies.
 */
import type { ConstellationState } from "@polaris/protocol";

/** The fields the choice reads; a record's `constellation` has them all. */
export interface Led {
  readonly id: string;
  readonly leadSessionId: string;
  readonly state: ConstellationState;
  readonly createdAt: string;
}

const LIVE: ReadonlySet<ConstellationState> = new Set(["planning", "running", "paused"]);

/** Not yet completed or archived: these come first in the menu. */
export const isLive = (state: ConstellationState) => LIVE.has(state);

/** Planning or running: the selector and its menu row carry the Working dither. */
export const isWorking = (state: ConstellationState) => state === "planning" || state === "running";

const newestFirst = (a: Led, b: Led) => b.createdAt.localeCompare(a.createdAt);

/** Every Constellation this session leads or led: live ones first, then the rest, newest first. */
export const ledBy = <A extends Led>(all: Iterable<A>, leadSessionId: string): ReadonlyArray<A> => {
  const mine = [...all].filter((c) => c.leadSessionId === leadSessionId).toSorted(newestFirst);

  return [...mine.filter((c) => isLive(c.state)), ...mine.filter((c) => !isLive(c.state))];
};

/**
 * The one the tab shows: the pick while it is still this Lead's, else the newest live one,
 * else the newest completed one. Null when every one is archived (the session no longer leads).
 */
export const shownOf = <A extends Led>(
  ordered: ReadonlyArray<A>,
  picked: string | null
): A | null => {
  const open = ordered.find((c) => c.state !== "archived") ?? null;

  if (open === null) return null;

  return ordered.find((c) => c.id === picked) ?? open;
};
