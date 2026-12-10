/** Why the Agent Session machine refuses a steer or its recall (`turn.steer`, `turn.recall`). */
import { childStopPending, CHILD_STOP_PENDING } from "./session.childStop.ts";
import type { SessionInput } from "./session.inputs.ts";
import { type SessionRecord, workingTurn } from "../store/model.ts";

const noTurn = (record: SessionRecord) =>
  workingTurn(record) === undefined || record.session.state === "in-terminal";

/** Why `Steer` is refused, or null: a Turn in flight whose Harness takes what it carries. */
export const steerRefusal = (
  record: SessionRecord,
  input: Extract<SessionInput, { type: "turn.steer" }>
): string | null => {
  if (childStopPending(record)) return CHILD_STOP_PENDING;

  if (noTurn(record)) return "there is no Turn in flight to steer";

  if (!input.canSteer) return `${record.session.harness} does not support steering`;

  return input.takesAttachments
    ? null
    : `${record.session.harness} can't take attachments in a steer`;
};

/** Why `RecallSteer` is refused, or null: a steer waits only on a Turn in flight. */
export const recallRefusal = (record: SessionRecord): string | null =>
  noTurn(record) ? "there is no Turn in flight to recall a steer from" : null;
