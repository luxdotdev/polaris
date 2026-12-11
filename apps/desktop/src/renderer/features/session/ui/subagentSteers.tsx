/**
 * A Polaris Subagent's steers in Output's Subagent tab, through its own session's outbox
 * (`../outbox.ts`): faded until its Harness takes one, then the landed bubble in its Turn;
 * one that doesn't land stays with the reason, Edit and Retry (DESIGN.md, Working strip).
 */
import type { Harness } from "@polaris/ui";
import type { SessionId } from "@polaris/protocol";
import { Commands } from "../../../commands.ts";
import type { SessionModel } from "../../../store/sessionModel.ts";
import { SentAttachments } from "../../attachments/index.ts";
import { dispatch, refusalText } from "../dispatch.ts";
import { isTurnPrompt } from "../model/polarisCard.ts";
import { steerOutgoing } from "../model/outbox.ts";
import { holdOutbox, sendSteer } from "../outboxRunner.ts";
import { useConnection } from "../../../shell/hooks.ts";
import {
  claimFailed,
  dropOutgoing,
  patchOutgoing,
  type StagedAttachment,
  uiKey,
  useSessionUi,
} from "../state.ts";
import { useEffect } from "react";
import { restoreSubagentDraft, subagentDraftKey } from "../subagentDrafts.ts";
import type { UserItem } from "./entries.tsx";
import { OutgoingMessage, Steered } from "./outgoing.tsx";
import type { SentWhere } from "./sentBody.tsx";
import type { SubagentGate } from "./subagentGate.ts";

export interface SubagentSteers {
  /** Steers the Turn in flight; false when there is none to steer. */
  readonly steer: (text: string) => boolean;
  /** Its steers not landed yet, and those that didn't land. */
  readonly pending: React.ReactNode;
  /** A message the user sent it, where it landed. */
  readonly renderUser: (item: UserItem) => React.ReactNode;
}

export const useSubagentSteers = ({
  hostKey,
  session,
  model,
  harness,
  canSteer,
  gate,
}: {
  readonly hostKey: string;
  readonly session: SessionId;
  readonly model: SessionModel;
  readonly harness: Harness | null;
  /** A Turn is in flight that takes steers now. */
  readonly canSteer: boolean;
  /** The pane's readiness gate: a steer or retry goes only while it is open. */
  readonly gate: SubagentGate;
}): SubagentSteers => {
  const key = uiKey(hostKey, session);
  const { outbox } = useSessionUi(key);
  const live = model.turns.at(-1);
  const where: SentWhere = { hostKey, harness, cwd: model.session?.cwd ?? "" };
  const steers = outbox.filter((entry) => entry.kind === "steer");

  const connection = useConnection();

  // The session's outbox runner settles its steers as the feed changes, shown or not.
  useEffect(() => {
    return holdOutbox(connection, hostKey, key, session);
  }, [connection, hostKey, key, session]);

  /** Sends a steer into the running Turn; `id` retries a failed one in its place. */
  const steerAs = (text: string, id?: string) => {
    if (live === undefined || live.turn.status !== "working" || !gate.still()) return false;
    const entry = steerOutgoing<StagedAttachment>(model.turns, live.turn.id, text);

    sendSteer(connection, hostKey, key, session, id === undefined ? entry : { ...entry, id });

    return true;
  };

  const steer = (text: string) => steerAs(text);

  const edit = (id: string, text: string) => {
    dropOutgoing(key, id);
    restoreSubagentDraft(subagentDraftKey(hostKey, session), text);
  };

  // A failed steer is steered again in its own row; one whose Turn is over goes as its next Turn
  // ("Send as next turn"), claimed first, so a second click finds it busy and sends nothing.
  const retry = (id: string, text: string) => {
    if (!gate.still()) return;

    if (canSteer && live?.turn.status === "working") {
      // Checked above, as `steerAs` checks again: the claimed row is always sent, never dropped.
      if (claimFailed(key, id, { status: "sending", error: null })) steerAs(text, id);

      return;
    }

    if (!claimFailed(key, id, { status: "sending", error: null, asTurn: true })) return;

    const command = Commands.SendTurn({
      sessionId: session,
      prompt: text,
      attachments: [],
      queue: true,
    });

    void dispatch(hostKey, command).then((sent) => {
      if (sent.ok) dropOutgoing(key, id);
      else
        patchOutgoing(key, id, () => ({
          status: "failed",
          error: refusalText(sent.error, hostKey),
          asTurn: false,
        }));
    });
  };

  const pending = steers.map((entry) => (
    <OutgoingMessage
      key={entry.id}
      entry={entry}
      where={where}
      canSteer={canSteer}
      held={null}
      retryBlocked={gate.reason}
      onRetry={() => retry(entry.id, entry.text)}
      onEdit={() => edit(entry.id, entry.text)}
    />
  ));

  const renderUser = (item: UserItem) => (
    <Steered
      key={item.id}
      text={item.text}
      where={where}
      caption={isTurnPrompt(item.id) ? "Sent" : undefined}
      above={<SentAttachments hostKey={hostKey} attachments={item.attachments} />}
    />
  );

  return { steer, pending, renderUser };
};
