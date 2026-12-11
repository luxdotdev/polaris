/**
 * The session's outbox (`model/outbox.ts`) at work: sends steers and queued
 * follow-ups, settles them as the feed shows them landing, and retries or
 * returns them to the draft. The view holds the session's runner (`outboxRunner.ts`), which sends.
 */
import type { SessionId } from "@polaris/protocol";
import { useEffect } from "react";
import type { SessionModel } from "../../store/sessionModel.ts";
import { queuedOutgoing, settleOutbox, steerOutgoing } from "./model/outbox.ts";
import { deliver, type Outbound } from "./outboxDeliver.ts";
import { holdOutbox, kickOutbox, type OutboxConnection } from "./outboxRunner.ts";
import { patchOutgoing, patchSessionUi, type StagedAttachment, useSessionUi } from "./state.ts";

export { deliver, type Outbound };

export interface OutboxInput {
  /** The runner sends from the store and holds the feed open after the view goes (`outboxRunner.ts`). */
  readonly connection: OutboxConnection;
  readonly hostKey: string;
  readonly uiKey: string;
  readonly sessionId: SessionId;
  readonly model: SessionModel;
  /** A Turn is in flight and can be steered. */
  readonly canSteer: boolean;
}

export interface OutboxActions {
  /** Attachments go only where the Daemon and Harness take them in a steer (`steersAttachments`). */
  readonly steer: (text: string, attachments?: ReadonlyArray<StagedAttachment>) => void;
  /** `shell`: a shell command (`!…`), run as the next Turn. */
  readonly queue: (
    text: string,
    attachments: ReadonlyArray<StagedAttachment>,
    shell?: boolean
  ) => void;
  readonly retry: (id: string) => void;
  /** Back into the draft (cancelling a queued follow-up, or editing a failed one). */
  readonly edit: (id: string) => void;
}

const append = (draft: string, text: string) => (draft.trim() === "" ? text : `${draft}\n${text}`);

/** Drops what landed and fails steers whose Turn ended, as the feed changes. */
export const useSettle = (
  uiKey: string,
  turns: SessionModel["turns"],
  outbox: ReadonlyArray<Outbound>
) =>
  useEffect(() => {
    const next = settleOutbox(outbox, turns);

    if (next !== outbox) patchSessionUi(uiKey, () => ({ outbox: next }));
  }, [uiKey, turns, outbox]);

export const useOutbox = (input: OutboxInput): OutboxActions => {
  const { connection, hostKey, uiKey, sessionId, model, canSteer } = input;
  const { outbox, recall } = useSessionUi(uiKey);
  const live = model.turns.at(-1);

  useEffect(() => {
    return holdOutbox(connection, hostKey, uiKey, sessionId);
  }, [connection, hostKey, uiKey, sessionId]);
  // A follow-up queued, retried or released from the composer may go now.
  useEffect(() => {
    kickOutbox(connection, hostKey, uiKey, sessionId);
  }, [connection, hostKey, uiKey, sessionId, outbox, recall]);

  const add = (entry: Outbound) =>
    patchSessionUi(uiKey, (ui) => ({ outbox: [...ui.outbox, entry] }));

  const steer = (text: string, attachments: ReadonlyArray<StagedAttachment> = []) => {
    if (live === undefined) return;
    const entry = steerOutgoing(model.turns, live.turn.id, text, attachments);

    add(entry);
    deliver(hostKey, uiKey, entry, sessionId);
  };

  const retry = (id: string) => {
    const entry = outbox.find((e) => e.id === id);

    if (entry === undefined) return;

    if (entry.kind === "steer" && canSteer && live !== undefined) {
      const again = steerOutgoing(model.turns, live.turn.id, entry.text, entry.attachments);

      patchOutgoing(uiKey, entry.id, () => ({ ...again, id: entry.id }));
      deliver(hostKey, uiKey, { ...again, id: entry.id }, sessionId);

      return;
    }

    // A steer whose Turn is over goes as the next Turn instead.
    patchOutgoing(uiKey, entry.id, () => ({
      kind: "queued",
      turnId: null,
      status: "waiting",
      error: null,
    }));
  };

  const edit = (id: string) =>
    patchSessionUi(uiKey, (ui) => {
      const entry = ui.outbox.find((e) => e.id === id);

      if (entry === undefined) return {};

      // Being edited in the composer already: cancelling leaves the draft as it is.
      if (ui.recall?.kind === "outbox" && ui.recall.id === id)
        return { outbox: ui.outbox.filter((e) => e.id !== id), recall: null };

      return {
        outbox: ui.outbox.filter((e) => e.id !== id),
        draft: append(ui.draft, entry.text),
        attachments: [...ui.attachments, ...entry.attachments],
      };
    });

  return {
    steer,
    queue: (text, attachments, shell) => add(queuedOutgoing(text, attachments, shell)),
    retry,
    edit,
  };
};
