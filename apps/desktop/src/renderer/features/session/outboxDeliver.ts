/** Dispatching one outbox entry (`model/outbox.ts`): a steer, or a queued follow-up as its Turn. */
import type { SessionId } from "@polaris/protocol";
import { Commands, newCommandId } from "../../commands.ts";
import { dispatch, refusalText } from "./dispatch.ts";
import { queuedCommand } from "./model/intent.ts";
import type { Outgoing } from "./model/outbox.ts";
import { dropOutgoing, patchOutgoing, type StagedAttachment } from "./state.ts";

export type Outbound = Outgoing<StagedAttachment>;

/** A steer's fields; `attachments` only when it carries some, so older Daemons decode it. */
const steerFields = (sessionId: SessionId, entry: Outbound) =>
  entry.attachments.length === 0
    ? { sessionId, text: entry.text }
    : { sessionId, text: entry.text, attachments: entry.attachments.map((a) => a.id) };

/**
 * Dispatch an entry's command; it goes `sent`, or `failed` with the Daemon's reason, and then
 * `answered` runs (its Turn may already show).
 */
export const deliver = (
  hostKey: string,
  uiKey: string,
  entry: Outbound,
  sessionId: SessionId,
  answered?: () => void
) => {
  const command =
    entry.kind === "steer"
      ? Commands.Steer(steerFields(sessionId, entry))
      : queuedCommand(sessionId, {
          text: entry.text,
          attachments: entry.attachments.map((a) => a.id),
          shell: entry.shell === true,
        });

  if (command === null) return dropOutgoing(uiKey, entry.id);
  // A steer keeps its commandId: ↑ names it to take the steer back (`RecallSteer`).
  const commandId = newCommandId();

  if (entry.kind === "steer") patchOutgoing(uiKey, entry.id, () => ({ commandId }));

  void dispatch(hostKey, command, commandId).then((sent) => {
    patchOutgoing(uiKey, entry.id, () =>
      sent.ok ? { status: "sent" } : { status: "failed", error: refusalText(sent.error) }
    );
    answered?.();
  });
};
