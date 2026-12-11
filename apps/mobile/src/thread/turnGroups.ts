/**
 * Turns as the Desktop App groups them (its `model/turnGroups.ts`): a Turn Polaris began with
 * Subagent reports (ADR 0143) folds into the Turn before it, which then shares one receipt and
 * one Turn menu. The Turns themselves are unchanged; only the thread's rows group them.
 */
import type { TurnEntry } from "./fold.ts";
import { compactionLine } from "./idleCompaction.ts";
import { reportsLine } from "./subagents.ts";
import { isWatchTurn } from "./watch.ts";

/**
 * Each listed Turn's group, opening Turn first; the same array for every member. Idle compaction
 * sits outside groups without breaking one; a Watch Turn takes no reports; a report Turn with
 * no Turn before it stands alone.
 */
export const turnGroups = (
  turns: ReadonlyArray<TurnEntry>
): ReadonlyMap<TurnEntry, ReadonlyArray<TurnEntry>> => {
  const groups = new Map<TurnEntry, ReadonlyArray<TurnEntry>>();
  let open: Array<TurnEntry> | null = null;

  for (const entry of turns) {
    if (compactionLine(entry.turn) !== null) continue;

    if (open !== null && reportsLine(entry.turn) !== null) open.push(entry);
    else open = isWatchTurn(entry) ? null : [entry];

    if (open !== null) groups.set(entry, open);
  }

  return groups;
};
