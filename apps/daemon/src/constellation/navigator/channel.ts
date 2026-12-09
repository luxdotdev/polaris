import { type SessionId, TurnItem } from "@polaris/protocol";
import type { ReadModel } from "../../store/model.ts";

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

export const foldNavigatorReply = (
  item: TurnItem,
  model: ReadModel,
  sessionId: SessionId
): TurnItem =>
  TurnItem.guards.AssistantMessage(item) && hasNavigatorChannel(model, sessionId)
    ? TurnItem.cases.AssistantMessage.make({ ...item, folded: true })
    : item;
