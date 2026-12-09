import { CommandId, type SessionId, type TurnId } from "@polaris/protocol";

const PREFIX = "resume-at-reset:";

export const isResetReceipt = (id: CommandId) => id.startsWith(PREFIX);

/** A small, durable automatic-resume budget per Turn, independent of reported reset times. */
export const resetReceipt = (sessionId: SessionId, turnId: TurnId, index: number) =>
  CommandId.make(`${PREFIX}${JSON.stringify([sessionId, turnId, index])}`);
