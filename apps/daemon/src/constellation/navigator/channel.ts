import { type SessionId, type TurnId, TurnItem, watchTriggered } from "@polaris/protocol";
import { Effect } from "effect";
import type { EventStore } from "../../store/EventStore.ts";
import { lastTurn, type ReadModel } from "../../store/model.ts";

const attached = new WeakMap<ReadModel["constellations"], ReadonlySet<SessionId>>();

/** The same role applies to streamed and committed output, even when attachment began mid-Turn. */
export const hasNavigatorChannel = (
  { constellations }: ReadModel,
  sessionId: SessionId
): boolean => {
  let sessions = attached.get(constellations);

  if (sessions === undefined) {
    const ids = new Set<SessionId>();

    for (const { graph } of constellations.values())
      if (graph.navigatorSessionId != null) ids.add(graph.navigatorSessionId);
    sessions = ids;
    attached.set(constellations, sessions);
  }

  return sessions.has(sessionId);
};

/** A Watch keeps its output channel after release, even for items reported late. */
export const isWatchOutput = Effect.fnUntraced(function* (
  store: EventStore["Service"],
  model: ReadModel,
  sessionId: SessionId,
  turnId: TurnId
) {
  const record = model.sessions.get(sessionId);

  if (record === undefined) return false;
  const last = lastTurn(record);

  if (last?.id === turnId) return watchTriggered(last.trigger);
  const turn = record.turns.findLast((candidate) => candidate.id === turnId);

  return watchTriggered((turn ?? (yield* store.readTurn({ sessionId, turnId })))?.trigger);
});

export const foldNavigatorReply = (
  item: TurnItem,
  model: ReadModel,
  sessionId: SessionId,
  fromWatch: boolean
): TurnItem =>
  TurnItem.guards.AssistantMessage(item) && (fromWatch || hasNavigatorChannel(model, sessionId))
    ? TurnItem.cases.AssistantMessage.make({ ...item, folded: true })
    : item;
