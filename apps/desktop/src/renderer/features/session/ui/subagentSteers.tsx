/**
 * A Polaris Subagent's steers in Output's Subagent tab, through its own session's outbox
 * (`../outbox.ts`): faded until its Harness takes one, then the landed bubble in its Turn;
 * one that doesn't land stays with the reason, Edit and Retry (DESIGN.md, Working strip).
 */
import type { Harness } from "@polaris/ui";
import type { SessionId } from "@polaris/protocol";
import { Predicate } from "effect";
import { useEffect } from "react";
import type { SessionModel } from "../../../store/sessionModel.ts";
import { useConnection } from "../../../shell/hooks.ts";
import { SentAttachments } from "../../attachments/index.ts";
import { isTurnPrompt } from "../model/polarisCard.ts";
import { holdOutbox } from "../outboxRunner.ts";
import { dropOutgoing, uiKey, useSessionUi } from "../state.ts";
import { restoreSubagentDraft, subagentDraftKey } from "../subagentDrafts.ts";
import type { UserItem } from "./entries.tsx";
import { OutgoingMessage, Steered } from "./outgoing.tsx";
import type { SentWhere } from "./sentBody.tsx";
import type { SubagentGate } from "./subagentGate.ts";
import {
  retrySteer,
  type SteerAt,
  steerInto,
  steerRetryOf,
  type SubagentSendMode,
} from "./subagentSend.ts";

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
  mode,
  gate,
}: {
  readonly hostKey: string;
  readonly session: SessionId;
  readonly model: SessionModel;
  readonly harness: Harness | null;
  /** What ↵ does now: the composer's mode, which a failed steer's button reads too. */
  readonly mode: SubagentSendMode;
  /** The pane's readiness gate: a steer or retry goes only while it is open. */
  readonly gate: SubagentGate;
}): SubagentSteers => {
  const key = uiKey(hostKey, session);
  const { outbox } = useSessionUi(key);
  const where: SentWhere = { hostKey, harness, cwd: model.session?.cwd ?? "" };
  const steers = outbox.filter((entry) => entry.kind === "steer");
  const connection = useConnection();
  const at: SteerAt = { connection, hostKey, key, session };
  const retry = steerRetryOf(mode);

  // The session's outbox runner settles its steers as the feed changes, shown or not.
  useEffect(() => {
    return holdOutbox(connection, hostKey, key, session);
  }, [connection, hostKey, key, session]);

  const steer = (text: string) => {
    const live = model.turns.at(-1);

    if (mode.kind !== "steer" || live?.turn.status !== "working" || !gate.still()) return false;
    steerInto(at, model.turns, live.turn.id, text);

    return true;
  };

  const edit = (id: string, text: string) => {
    dropOutgoing(key, id);
    restoreSubagentDraft(subagentDraftKey(hostKey, session), text);
  };

  const pending = steers.map((entry) => (
    <OutgoingMessage
      key={entry.id}
      entry={entry}
      where={where}
      canSteer={Predicate.isTagged(retry, "Steer")}
      held={null}
      retryBlocked={Predicate.isTagged(retry, "Wait") ? retry.reason : null}
      onRetry={() =>
        retrySteer(at, {
          retry,
          id: entry.id,
          text: entry.text,
          turns: model.turns,
          still: gate.still,
        })
      }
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
