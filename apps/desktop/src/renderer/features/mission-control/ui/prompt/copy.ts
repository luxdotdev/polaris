/** The prompt's words: the drill-in, the keys list and the footer while drilled in. */

import { shortcutLabel } from "../../../../../shared/chord.ts";

export const DRILL_COPY = {
  placeholder: "Find a task in this constellation",
  listLabel: "Tasks",
  noMatch: "No task matches",
  gone: "This constellation is no longer here",
} as const;

/** The footer while drilled in: the tab's keys at this card's size. */
export const drillKeyHints = (): ReadonlyArray<readonly [key: string, label: string]> => [
  ["↑↓", "move"],
  ["↵", "open"],
  ["←→", "fold"],
  [shortcutLabel("Shift+Tab"), "back"],
];

/** `?`'s list: every key and prefix, labelled. */
export const allKeys = (): ReadonlyArray<readonly [key: string, label: string]> => [
  [`↑↓ or ${shortcutLabel("Ctrl+N")} ${shortcutLabel("Ctrl+P")}`, "move"],
  ["↵", "open"],
  [shortcutLabel("CmdOrCtrl+Enter"), "open in Review"],
  [`${shortcutLabel("CmdOrCtrl+1")}–9`, "open the row with that number"],
  ["tab", "look inside a lead"],
  [`${shortcutLabel("Shift+Tab")} or ${shortcutLabel("Backspace")}`, "back out"],
  ["←→", "fold or open a group inside a lead"],
  ["esc", "back out, then close"],
];
