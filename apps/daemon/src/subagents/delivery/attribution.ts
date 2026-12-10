import { TurnId } from "@polaris/protocol";

const SEND_PREFIX = "turn_subagent_send_";

/** A Daemon-minted Turn id keeps the source when a queued send becomes a Turn. */
export const subagentSendTurnId = () => TurnId.make(`${SEND_PREFIX}${crypto.randomUUID()}`);

export const isSubagentSendTurn = (id: TurnId) => id.startsWith(SEND_PREFIX);
