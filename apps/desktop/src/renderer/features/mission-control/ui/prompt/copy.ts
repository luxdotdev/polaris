/** The prompt's words: the drill-in, the keys list and the footer while drilled in. */

import { shortcutLabel } from "../../../../../shared/chord.ts";
import type { InsideFeed, InsideGroup } from "./inside.ts";
import type { DrillKind } from "./state.ts";

export const DRILL_COPY = {
  listLabel: "Tasks",
  noMatch: "No task matches",
} as const;

export const DRILL_PLACEHOLDER: Readonly<Record<DrillKind, string>> = {
  lead: "Find a task in this constellation",
  session: "Find a turn or file in this session",
  workspace: "Find a session or worktree in this workspace",
};

export const DRILL_GONE: Readonly<Record<DrillKind, string>> = {
  lead: "This constellation is no longer here",
  session: "This session is no longer here",
  workspace: "This workspace is no longer here",
};

/** The headings inside a session or workspace. */
export const INSIDE_LABELS: Readonly<Record<InsideGroup["id"], string>> = {
  sessions: "Sessions",
  worktrees: "Worktrees",
  turns: "Turns",
  files: "Changed files",
};

export const INSIDE_LIST_LABEL = {
  session: "Turns and changed files",
  workspace: "Sessions and worktrees",
} as const;

/** What the list says inside a session or workspace without a row. */
export const insideEmpty = (
  kind: "session" | "workspace",
  feed: InsideFeed,
  text: string
): string => {
  if (feed === "away") return "Connect the host to look inside this session";

  if (feed === "reading") return "Reading this session…";

  if (kind === "session") return text === "" ? "No turns yet" : `No turn or file matches “${text}”`;

  return text === "" ? "No sessions yet" : `No session or worktree matches “${text}”`;
};

/** The footer while drilled in: the tab's keys at this card's size. */
export const drillKeyHints = (): ReadonlyArray<readonly [key: string, label: string]> => [
  ["↑↓", "move"],
  ["↵", "open"],
  ["←→", "fold"],
  [shortcutLabel("Shift+Tab"), "back"],
];

/** The footer inside a session or workspace; only a workspace's rows have more inside. */
export const insideKeyHints = (
  kind: "session" | "workspace"
): ReadonlyArray<readonly [key: string, label: string]> => [
  ["↑↓", "move"],
  ["↵", "open"],
  ...(kind === "workspace" ? [["tab", "look inside"] as const] : []),
  [shortcutLabel("Shift+Tab"), "back"],
];

/** `?`'s list: every key and prefix, labelled. */
export const allKeys = (): ReadonlyArray<readonly [key: string, label: string]> => [
  [`↑↓ or ${shortcutLabel("Ctrl+N")} ${shortcutLabel("Ctrl+P")}`, "move"],
  ["↵", "open"],
  [shortcutLabel("CmdOrCtrl+Enter"), "open in Review"],
  [`${shortcutLabel("CmdOrCtrl+1")}–9`, "open the row with that number"],
  ["tab", "look inside a session, workspace or lead"],
  [`${shortcutLabel("Shift+Tab")} or ${shortcutLabel("Backspace")}`, "back out"],
  ["←→", "fold or open a group inside a lead"],
  ["esc", "back out, then close"],
];
