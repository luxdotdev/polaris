import { type ConnectionState, TurnItem } from "@polaris/protocol";
import type { SubagentView, TurnView } from "../../../store/sessionModel.ts";
import { quietOpening } from "./idleCompaction.ts";
import { type SubagentCard, subagentCard, type SubagentFeed } from "./subagents.ts";

const PROMPT = "prompt:";

/** A message that started one of its Turns, rather than a steer that landed in one. */
export const isTurnPrompt = (itemId: string) => itemId.startsWith(PROMPT);

/**
 * A Polaris Subagent's card from its own session's Turns: Turn 0's prompt is the task, each later
 * message the user sent it reads as a steer, then that Turn's items (ADR 0143). A Turn its
 * Harness or Polaris started has no message from the user: only its items show. Only recent
 * Turns may be loaded: without Turn 0 the task is the roster's title.
 */
export const polarisCard = (
  view: SubagentView,
  turns: ReadonlyArray<TurnView>,
  inspectFolded = false,
  feed: SubagentFeed = "live"
): SubagentCard => {
  const items = turns.flatMap((turn) => [
    ...(turn.turn.index === 0 || quietOpening(turn.turn) !== null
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

  const first = turns.find(({ turn }) => turn.index === 0 && quietOpening(turn) === null);
  const older = turns.length > 0 && !turns.some(({ turn }) => turn.index === 0);
  const task = first?.turn.prompt ?? (older ? view.subagent.title : "");

  return task.trim() === "" ? { ...card, feed } : { ...card, task, feed };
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
