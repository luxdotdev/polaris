/**
 * The thread's floating chrome (Paper MR-1a, MR-1b; ENG-1660): it hides as the transcript scrolls
 * back and returns as it scrolls forward. Offsets are the inverted list's distance from its newest
 * end, so scrolling back raises the offset.
 */

/** Near the newest end the chrome always shows: the latest Turn keeps its title. */
export const SHOWN_WITHIN = 24;

/** Points of travel in one direction before the chrome changes, so a jitter doesn't flicker it. */
export const TRAVEL = 12;

export interface ChromeScroll {
  readonly shown: boolean;
  /** Where the current run of travel in one direction began. */
  readonly anchor: number;
  readonly offset: number;
}

export const CHROME_AT_LATEST: ChromeScroll = { shown: true, anchor: 0, offset: 0 };

/** The chrome after the list reports `reported`; a bounce past the oldest end (`end`) isn't travel. */
export const chromeScroll = (was: ChromeScroll, reported: number, end = Infinity): ChromeScroll => {
  const offset = Math.min(reported, Math.max(end, 0));

  if (offset <= SHOWN_WITHIN) return { shown: true, anchor: offset, offset };

  // A repeated offset is no travel either way: it must not turn a run around.
  if (offset === was.offset) return was;

  const back = offset > was.offset;
  const turned = was.offset !== was.anchor && back !== was.offset > was.anchor;
  const anchor = turned ? was.offset : was.anchor;
  const travelled = Math.abs(offset - anchor);

  if (travelled < TRAVEL) return { shown: was.shown, anchor, offset };

  return { shown: !back, anchor, offset };
};

/** Folded landscape (MR-1c): too short for two rows of chrome, so one pill carries it all. */
export const ONE_PILL_BELOW = 500;

export interface PaneSize {
  readonly width: number;
  readonly height: number;
}

/**
 * The arrangement for the pane the thread fills, as laid out before the keyboard: its frame, not
 * the transcript's, which the keyboard and the composer resize. Unmeasured, the buttons.
 */
export const chromeArrangement = (pane: PaneSize | null): "buttons" | "pill" =>
  pane !== null && pane.width > pane.height && pane.height < ONE_PILL_BELOW ? "pill" : "buttons";
