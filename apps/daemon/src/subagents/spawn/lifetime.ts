import type { SessionId } from "@polaris/protocol";
import { workingTurn, type ReadModel, type SessionRecord } from "../../store/model.ts";
import { decideSession } from "../../engine/session.ts";
import { clearQueue } from "../../engine/session.queue.ts";

export const parentArchived = (model: ReadModel, record: SessionRecord | undefined) => {
  const link = record?.session.subagent;

  return (
    link !== undefined && model.sessions.get(link.parentSessionId)?.session.state === "archived"
  );
};

/** Committed with the parent archive so a completing child can't run its queued Turns. */
export const endChildWork = (model: ReadModel, parent: SessionId, at: string) =>
  [...model.sessions.values()].flatMap((record) => {
    if (record.session.subagent?.parentSessionId !== parent) return [];
    const stop = decideSession(record, { type: "turn.interrupt", at, force: false });

    return [...stop.events, ...clearQueue(record, "The parent session was archived")];
  });

/** A handover archives through its journal, then invokes the Lead retirement hook. */
export const pendingChildStops = (model: ReadModel, parent: SessionId) =>
  [...model.sessions.values()].flatMap((record) =>
    record.session.subagent?.parentSessionId === parent &&
    workingTurn(record)?.interruptRequestedAt != null
      ? [record.session.id]
      : []
  );
