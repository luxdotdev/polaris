import { type ConnectionState, TurnItem } from "@polaris/protocol";
import type { SubagentView, TurnView } from "../../../store/sessionModel.ts";
import { quietOpening } from "./idleCompaction.ts";
import { type SubagentCard, subagentCard, type SubagentFeed } from "./subagents.ts";

const PROMPT = "prompt:";

/** A message that started one of its Turns, rather than a steer that landed in one. */
export const isTurnPrompt = (itemId: string) => itemId.startsWith(PROMPT);

/**
 * A Polaris Subagent's card from its own session's Turns: its first prompt is the task, each
 * message the user sent it reads as a steer, then that Turn's items (ADR 0143). A Turn its
 * Harness or Polaris started has no message from the user: only its items show.
 */
export const polarisCard = (
  view: SubagentView,
  turns: ReadonlyArray<TurnView>,
  inspectFolded = false,
  feed: SubagentFeed = "live"
): SubagentCard => {
  const items = turns.flatMap((turn, n) => [
    ...(n === 0 || quietOpening(turn.turn) !== null
      ? []
      : [
          TurnItem.cases.UserMessage.make({
            id: `${PROMPT}${turn.turn.id}`,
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

/**
 * Its own feed's phase: the Host's Connection State first, then whether its Snapshot is in.
 * Cached Turns before the Snapshot are stale, never live.
 */
export const polarisFeed = (
  model: { readonly synchronized: boolean; readonly turns: ReadonlyArray<TurnView> },
  connection: ConnectionState | undefined
): SubagentFeed => {
  if (connection !== "connected") return "away";

  if (!model.synchronized) return model.turns.length > 0 ? "stale" : "loading";

  return model.turns.length > 0 ? "live" : "empty";
};
