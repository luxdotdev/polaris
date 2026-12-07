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

/** The selector's order: live ones first, then the rest, newest first. */
export const inMenuOrder = <A extends Led>(all: Iterable<A>): ReadonlyArray<A> => {
  const sorted = [...all].toSorted(newestFirst);

  return [...sorted.filter((c) => isLive(c.state)), ...sorted.filter((c) => !isLive(c.state))];
};

/** Every Constellation this session leads or led, in the selector's order. */
export const ledBy = <A extends Led>(all: Iterable<A>, leadSessionId: string): ReadonlyArray<A> =>
  inMenuOrder([...all].filter((c) => c.leadSessionId === leadSessionId));

/** A pick in the selector, with the Constellations the Lead had when it was made. */
export interface ShownPick {
  readonly id: string;
  readonly known: ReadonlySet<string>;
}

/**
 * The one the tab shows: the pick while it is still this Lead's and no live one started since,
 * else the newest live one, else the newest completed one. Null when every one is archived.
 */
export const shownOf = <A extends Led>(
  ordered: ReadonlyArray<A>,
  picked: ShownPick | null
): A | null => {
  const open = ordered.find((c) => c.state !== "archived") ?? null;

  if (open === null || picked === null) return open;

  const startedSince = ordered.some((c) => isLive(c.state) && !picked.known.has(c.id));

  return startedSince ? open : (ordered.find((c) => c.id === picked.id) ?? open);
};
