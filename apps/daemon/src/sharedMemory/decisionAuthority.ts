import type { RequestId, SessionId } from "@polaris/protocol";
import { workingTurn, type ReadModel } from "../store/model.ts";
import type { EventStore } from "../store/EventStore.ts";

const PREFIX = "shared-memory-decision-";

export const memoryDecisionPrefix = PREFIX;

export const isMemoryDecision = (id: RequestId) => id.startsWith(PREFIX);

interface Pending {
  readonly sessionId: SessionId;
  authority?: () => boolean;
}

const gates = new WeakMap<EventStore["Service"], Map<RequestId, Pending>>();

export const openMemoryDecision = (
  store: EventStore["Service"],
  id: RequestId,
  sessionId: SessionId
) => {
  const pending = gates.get(store) ?? new Map<RequestId, Pending>();
  const gate: Pending = { sessionId };
  gates.set(store, pending);
  pending.set(id, gate);

  return {
    authorized: () => gate.authority?.() === true,
    close: () => pending.delete(id),
  };
};

/** Called under the event store's commit lock, before the pending Approval can be resolved. */
export const authorizeMemoryDecision = (
  store: EventStore["Service"],
  model: ReadModel,
  id: RequestId,
  sessionId: SessionId,
  authority: (() => boolean) | undefined
) => {
  const gate = gates.get(store)?.get(id);
  const record = model.sessions.get(sessionId);
  const request = record?.pending.get(id);
  const turn = record === undefined ? undefined : workingTurn(record);

  if (
    gate?.sessionId !== sessionId ||
    request === undefined ||
    turn === undefined ||
    request.turnId !== turn.id ||
    turn.interruptRequestedAt != null ||
    authority?.() !== true
  )
    return false;

  gate.authority = authority;

  return true;
};
