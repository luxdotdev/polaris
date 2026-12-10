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
import { send } from "../dispatch.ts";
import { isTurnPrompt } from "../model/polarisCard.ts";
import { steerOutgoing } from "../model/outbox.ts";
import { deliver, useSettle } from "../outbox.ts";
import {
  dropOutgoing,
  patchSessionUi,
  type StagedAttachment,
  uiKey,
  useSessionUi,
} from "../state.ts";
import { restoreSubagentDraft, subagentDraftKey } from "../subagentDrafts.ts";
import type { UserItem } from "./entries.tsx";
import { OutgoingMessage, Steered } from "./outgoing.tsx";
import type { SentWhere } from "./sentBody.tsx";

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
}: {
  readonly hostKey: string;
  readonly session: SessionId;
  readonly model: SessionModel;
  readonly harness: Harness | null;
  /** A Turn is in flight that takes steers now. */
  readonly canSteer: boolean;
}): SubagentSteers => {
  const key = uiKey(hostKey, session);
  const { outbox } = useSessionUi(key);
  const live = model.turns.at(-1);
  const where: SentWhere = { hostKey, harness, cwd: model.session?.cwd ?? "" };
  const steers = outbox.filter((entry) => entry.kind === "steer");

  useSettle(key, model.turns, outbox);

  const steer = (text: string) => {
    if (live === undefined || live.turn.status !== "working") return false;
    const entry = steerOutgoing<StagedAttachment>(model.turns, live.turn.id, text);

    patchSessionUi(key, (ui) => ({ outbox: [...ui.outbox, entry] }));
    deliver(hostKey, key, entry, session);

    return true;
  };

  const edit = (id: string, text: string) => {
    dropOutgoing(key, id);
    restoreSubagentDraft(subagentDraftKey(hostKey, session), text);
  };

  // A steer whose Turn is over goes as its next Turn instead ("Send as next turn").
  const retry = (id: string, text: string) => {
    if (canSteer && live !== undefined) {
      dropOutgoing(key, id);
      steer(text);

      return;
    }

    void send(
      hostKey,
      Commands.SendTurn({ sessionId: session, prompt: text, attachments: [], queue: true }),
      "Couldn't send"
    ).then((ok) => {
      if (ok) dropOutgoing(key, id);
    });
  };

  const pending = steers.map((entry) => (
    <OutgoingMessage
      key={entry.id}
      entry={entry}
      where={where}
      canSteer={canSteer}
      held={null}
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
