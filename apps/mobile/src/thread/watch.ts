/**
 * Watch Turns folded away (ADR 0122): a Navigator's Turns that Polaris started when the Lead's
 * Turns ended show only what the Navigator said with `message_user`, under one disclosure per
 * run of them; opening it, or Developer Mode, shows them in full.
 */
import { type TurnItem, watchTriggered } from "@polaris/protocol";
import { Predicate } from "effect";
import type { TurnEntry } from "./fold.ts";
import type { ThreadRow } from "./rows.ts";

const MESSAGE_USER = /^(?:mcp__polaris(?:_\d+)?__|polaris(?:_\d+)?\.)message_user$/;

/** What a `message_user` call said, or null for any other item. */
export const messageText = (item: TurnItem): string | null => {
  if (!Predicate.isTagged(item, "ToolCall") || !MESSAGE_USER.test(item.name)) return null;
  const text = Predicate.hasProperty(item.input, "text") ? item.input.text : null;

  return Predicate.isString(text) && text.trim() !== "" ? text : null;
};

export const isWatchTurn = (entry: TurnEntry) => watchTriggered(entry.turn.trigger);

/** The disclosure's line: "Watching the lead" while one works, else how many it holds. */
export const watchSummary = (group: ReadonlyArray<TurnEntry>): string => {
  if (group.some((entry) => entry.turn.status === "working")) return "Watching the lead";

  return group.length === 1 ? "Watched the lead" : `Watched the lead · ${group.length} turns`;
};

const messageRows = (entry: TurnEntry): ReadonlyArray<ThreadRow> => {
  const done = new Set(entry.items.map((item) => item.id));

  return [...entry.items, ...entry.live.filter((item) => !done.has(item.id))].flatMap((item) => {
    const text = messageText(item);

    return text === null
      ? []
      : [
          {
            kind: "reply" as const,
            key: `${entry.turn.id}:${item.id}`,
            turnId: entry.turn.id,
            itemId: item.id,
            text,
            turn: null,
            receipt: null,
          },
        ];
  });
};

const groupRows = (
  group: ReadonlyArray<TurnEntry>,
  expanded: ReadonlySet<string>,
  rowsOf: (entry: TurnEntry) => ReadonlyArray<ThreadRow>
): ReadonlyArray<ThreadRow> => {
  const [first] = group;

  if (first === undefined) return [];
  const key = `${first.turn.id}:watch`;
  const open = expanded.has(key);

  const head: ThreadRow = {
    kind: "watch",
    key,
    turnId: first.turn.id,
    summary: watchSummary(group),
    open,
  };

  return [head, ...group.flatMap(open ? rowsOf : messageRows)];
};

/** Every Turn's rows in order, each run of Watch Turns behind its disclosure. */
export const foldWatchTurns = (
  turns: ReadonlyArray<TurnEntry>,
  expanded: ReadonlySet<string>,
  rowsOf: (entry: TurnEntry) => ReadonlyArray<ThreadRow>
): ReadonlyArray<ThreadRow> => {
  const rows: Array<ThreadRow> = [];
  let group: Array<TurnEntry> = [];

  const flush = () => {
    rows.push(...groupRows(group, expanded, rowsOf));
    group = [];
  };

  for (const entry of turns) {
    if (isWatchTurn(entry)) {
      group.push(entry);
      continue;
    }

    flush();
    rows.push(...rowsOf(entry));
  }

  flush();

  return rows;
};
