/** Continuations share their opening Turn's receipt and menu, as on Desktop. */
import { continuesUserTurn } from "@polaris/protocol";
import type { TurnEntry } from "./fold.ts";
import { isIdleCompaction } from "./idleCompaction.ts";
import { isWatchTurn } from "./watch.ts";

/** Idle compaction stays a quiet line outside the menu; Watch Turns have a separate disclosure. */
export const turnGroups = (
  turns: ReadonlyArray<TurnEntry>
): ReadonlyMap<TurnEntry, ReadonlyArray<TurnEntry>> => {
  const groups = new Map<TurnEntry, ReadonlyArray<TurnEntry>>();
  let open: Array<TurnEntry> | null = null;

  for (const entry of turns) {
    if (isIdleCompaction(entry.turn)) continue;

    if (open !== null && continuesUserTurn(entry.turn)) open.push(entry);
    else open = isWatchTurn(entry) ? null : [entry];

    if (open !== null) groups.set(entry, open);
  }

  return groups;
};
