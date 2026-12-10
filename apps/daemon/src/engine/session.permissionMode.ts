import { DomainEvent, type PermissionMode } from "@polaris/protocol";
import { type SessionRecord, workingTurn } from "../store/model.ts";
import type { SessionInput } from "./session.inputs.ts";
import { stopRequest } from "./session.interrupt.ts";
import { type Context, type Enqueue, need, reject, settle } from "./session.settle.ts";
import { capPermission } from "./sessionGrantPolicy.ts";

export const unarchive = (
  {
    context,
    event,
  }: { context: Context; event: Extract<SessionInput, { type: "session.unarchive" }> },
  enq: Enqueue
) => {
  const record = need(context);
  const { id: sessionId, permissionMode: prior } = record.session;
  const permissionMode = capPermission(prior, event.permissionCeiling ?? prior);

  const events =
    permissionMode === prior
      ? []
      : [DomainEvent.cases.SessionPermissionModeChanged.make({ sessionId, permissionMode })];

  return settle(enq, record, events, { state: "dormant" });
};

const modeRank: Record<PermissionMode, number> = {
  plan: 0,
  supervised: 1,
  "auto-edits": 2,
  auto: 3,
  "full-access": 4,
};

const stopForTightening = (
  record: SessionRecord,
  { argvMode, permissionMode, at }: Extract<SessionInput, { type: "permissionMode.set" }>
) => {
  if (argvMode === null) return null;
  const turn = workingTurn(record);

  if (turn === undefined) return null;
  // Until the prompt is in flight, a tightening cancels delivery under the prior settings.
  const running = argvMode.running;
  const prior = running?.turnId === turn.id ? running.mode : record.session.permissionMode;

  return modeRank[permissionMode] < modeRank[prior] ? stopRequest(turn, at) : null;
};

export const changePermissionMode = (
  record: SessionRecord,
  event: Extract<SessionInput, { type: "permissionMode.set" }>,
  enq: Enqueue
) => {
  if (record.session.permissionMode === event.permissionMode) return undefined;

  if (event.modeRefusal != null) return reject(enq, event.modeRefusal);

  const changed = DomainEvent.cases.SessionPermissionModeChanged.make({
    sessionId: record.session.id,
    permissionMode: event.permissionMode,
  });

  const stop = stopForTightening(record, event);

  return settle(enq, record, stop === null ? [changed] : [changed, stop]);
};
