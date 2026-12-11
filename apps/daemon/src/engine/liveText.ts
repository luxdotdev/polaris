/**
 * A message's text so far for a Client that subscribes mid-message (ENG-1508): sent at offset 0
 * right after `Synchronized`, so each live piece that follows lands on the same characters.
 */
import { SessionStreamItem, type Turn } from "@polaris/protocol";
import { Predicate } from "effect";
import type { InFlight } from "../store/hub.ts";

/** Item ids `head` already carries as completed, in its snapshot or its replay. */
const completedIn = (head: ReadonlyArray<SessionStreamItem>): ReadonlySet<string> => {
  const ids = new Set<string>();

  for (const item of head) {
    if (Predicate.isTagged(item, "Snapshot")) {
      for (const detail of item.turns) for (const done of detail.items) ids.add(done.id);
    } else if (
      Predicate.isTagged(item, "Event") &&
      Predicate.isTagged(item.envelope.event, "TurnItemCompleted")
    )
      ids.add(item.envelope.event.item.id);
  }

  return ids;
};

/**
 * A `Delta` at offset 0 for each message the working Turn is still writing. A commit's model
 * lands before the hub hears of it, so an item `head` already completed is left out.
 */
export const textSoFar = (
  flight: InFlight | null,
  turns: ReadonlyArray<Turn>,
  head: ReadonlyArray<SessionStreamItem>
): ReadonlyArray<SessionStreamItem> => {
  if (flight === null || !turns.some((t) => t.id === flight.turnId && t.status === "working"))
    return [];
  const completed = completedIn(head);

  return [...flight.texts].flatMap(([itemId, text]) =>
    text === "" || completed.has(itemId)
      ? []
      : [
          SessionStreamItem.cases.Delta.make({
            turnId: flight.turnId,
            itemId,
            field: "text",
            text,
            subagentId: null,
            offset: 0,
          }),
        ]
  );
};
