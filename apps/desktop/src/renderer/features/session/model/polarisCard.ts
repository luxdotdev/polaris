import { type ConnectionState, TurnItem } from "@polaris/protocol";
import type { SubagentView, TurnView } from "../../../store/sessionModel.ts";
import { type SubagentCard, subagentCard, type SubagentFeed } from "./subagents.ts";

/**
 * A Polaris Subagent's card from its own session's Turns: its first prompt is the task, each
 * message the user sent it reads as a steer, then that Turn's items (ADR 0143).
 */
export const polarisCard = (
  view: SubagentView,
  turns: ReadonlyArray<TurnView>,
  inspectFolded = false,
  feed: SubagentFeed = "live"
): SubagentCard => {
  const items = turns.flatMap((turn, n) => [
    ...(n === 0
      ? []
      : [
          TurnItem.cases.UserMessage.make({
            id: `prompt:${turn.turn.id}`,
            text: turn.turn.prompt,
            startedAt: turn.turn.startedAt,
          }),
        ]),
    ...turn.items,
  ]);

  const live = new Map(turns.flatMap((turn) => [...turn.live]));

  const card = subagentCard(
    { ...view, items: [...view.items, ...items], live },
    undefined,
    inspectFolded
  );

  const task = turns[0]?.turn.prompt ?? null;

  return task === null || task.trim() === "" ? { ...card, feed } : { ...card, task, feed };
};

/** Its own feed's phase: the Host's Connection State first, then whether its Snapshot is in. */
export const polarisFeed = (
  model: { readonly synchronized: boolean; readonly turns: ReadonlyArray<TurnView> },
  connection: ConnectionState | undefined
): SubagentFeed => {
  if (connection !== "connected") return "away";

  if (model.turns.length > 0) return "live";

  return model.synchronized ? "empty" : "loading";
};
