/** The agent's latest words in a session, for a preview outside its conversation. */
import { entriesInStartOrder, type TurnView } from "../../../store/sessionModel.ts";
import { completedItemView, liveItemView } from "./items.ts";

export interface LatestMessage {
  readonly text: string;
  /** Still streaming. */
  readonly live: boolean;
}

/** The last message with words in it, from the newest Turn that has one. */
export const latestMessage = (turns: ReadonlyArray<TurnView>): LatestMessage | null => {
  for (const turn of turns.toReversed()) {
    for (const entry of entriesInStartOrder(turn).toReversed()) {
      const item =
        entry.kind === "completed"
          ? completedItemView(entry.item)
          : liveItemView(entry.id, entry.live);

      if (item.kind === "message" && item.text.trim() !== "")
        return { text: item.text, live: item.live };
    }
  }

  return null;
};
