/**
 * The Turn in flight as an Aside sees it (ADR 0125): its committed items, then what it is
 * doing now and has not committed, from the live output the hub keeps (`../store/hub.ts`).
 */
import { type Turn, type TurnId, TurnItem } from "@polaris/protocol";
import type { InFlight } from "../store/hub.ts";
import { MESSAGE_LIMIT } from "./activity.ts";

/** A message still being written, as the item it will complete as; a cut start is marked. */
const writing = (id: string, text: string): TurnItem =>
  TurnItem.cases.AssistantMessage.make({
    id,
    // The newest text is what "what is it doing now" asks about, so the start is what goes.
    text: text.length > MESSAGE_LIMIT ? `…${text.slice(1 - MESSAGE_LIMIT)}` : text,
  });

/** `items` with the working Turn's uncommitted output after its committed items. */
export const withInFlight = (
  turns: ReadonlyArray<Turn>,
  items: ReadonlyMap<TurnId, ReadonlyArray<TurnItem>>,
  live: InFlight | null
): ReadonlyMap<TurnId, ReadonlyArray<TurnItem>> => {
  const turn = turns.find((t) => t.id === live?.turnId && t.status === "working");

  if (live === null || turn === undefined) return items;
  const committed = items.get(turn.id) ?? [];
  const known = new Set(committed.map((item) => item.id));

  const running = [...live.items.values()].filter((item) => !known.has(item.id));

  const texts = [...live.texts].flatMap(([id, text]) =>
    known.has(id) || live.items.has(id) || text.trim() === "" ? [] : [writing(id, text)]
  );

  return running.length + texts.length === 0
    ? items
    : new Map(items).set(turn.id, [...committed, ...running, ...texts]);
};
