/** The prompt's words: the drill-in, the keys list and the footer while drilled in. */

export const DRILL_COPY = {
  placeholder: "Find a task in this constellation",
  listLabel: "Tasks",
  noMatch: "No task matches",
  gone: "This constellation is no longer here",
} as const;

/** The footer while drilled in: the tab's keys at this card's size. */
export const DRILL_KEY_HINTS: ReadonlyArray<readonly [key: string, label: string]> = [
  ["↑↓", "move"],
  ["↵", "open"],
  ["←→", "fold"],
  ["⇧tab", "back"],
];

/** `?`'s list: every key and prefix, labelled. */
export const ALL_KEYS: ReadonlyArray<readonly [key: string, label: string]> = [
  ["↑↓ or ⌃N ⌃P", "move"],
  ["↵", "open"],
  ["⌘↵", "open in Review"],
  ["⌘1–9", "open the row with that number"],
  ["tab", "look inside a lead"],
  ["⇧tab or ⌫", "back out"],
  ["←→", "fold or open a group inside a lead"],
  ["esc", "back out, then close"],
];
