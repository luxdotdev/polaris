/**
 * Sends "Fork a turn" (ENG-1668): the ForkSession, then the prompt, if any, as the fork's first Turn.
 * A prompt the Host refuses once the fork exists moves to the fork's own composer, to send again.
 */
import {
  type AttachmentId,
  type Capability,
  Command,
  type CommandId,
  type ModelId,
  type ReasoningEffort,
  type SessionId,
} from "@polaris/protocol";
import type { NewSessionApi } from "./api.ts";
import { ForkView } from "./forkSource.ts";
import { newCommandId } from "./latch.ts";
import { failureText } from "./model.ts";

/** What the chip shows, as `ModelView` commands it; its module would bring React Native types here. */
interface ForkModel {
  readonly model: ModelId | null;
  readonly effort: ReasoningEffort | null;
  readonly daybreak: boolean;
}

/** The fork on the Model the chip shows; null until there is a Turn to fork. */
export const forkStart = (
  view: ForkView,
  sessionId: SessionId,
  model: ForkModel | null,
  capabilities: ReadonlyArray<Capability>
): Command | null => {
  if (!ForkView.$is("Ready")(view) || model === null) return null;
  const { session, turn } = view;

  const fork = {
    sessionId,
    fromSessionId: session.id,
    fromTurnId: turn.turnId,
    harness: session.harness,
    model: model.model,
    effort: model.effort,
  };

  // Off is sent too: a fork without `daybreak` keeps its parent's, as one on no chosen Model should.
  return Command.cases.ForkSession.make(
    model.model !== null && capabilities.includes("session.daybreak")
      ? { ...fork, daybreak: model.daybreak }
      : fork
  );
};

export interface ForkPrompt {
  readonly sessionId: SessionId;
  readonly text: string;
  readonly attachments: ReadonlyArray<AttachmentId>;
}

/** The fork exists but its prompt didn't go: why, and whether its composer now holds the text. */
export interface Unsent {
  readonly reason: string;
  readonly kept: boolean;
  readonly attachments: number;
}

/** Null when everything went; rejects only when the Host refused the fork itself. */
export const sendFork = async (
  api: Pick<NewSessionApi, "dispatch" | "saveDraft">,
  hostId: string,
  commandId: CommandId,
  fork: Command,
  prompt: ForkPrompt
): Promise<Unsent | null> => {
  await api.dispatch(hostId, commandId, fork);
  const text = prompt.text.trim();
  const { sessionId, attachments } = prompt;

  if (text === "" && attachments.length === 0) return null;

  try {
    await api.dispatch(
      hostId,
      newCommandId(),
      Command.cases.SendTurn.make({ sessionId, prompt: text, attachments: [...attachments] })
    );

    return null;
  } catch (failure) {
    const kept = await api.saveDraft(hostId, sessionId, prompt.text).then(
      () => true,
      () => false
    );

    return { reason: failureText(failure), kept, attachments: attachments.length };
  }
};

/** The alert's words over the opened fork: why, then where the prompt is. Drafts are text only. */
export const unsentNotice = ({ reason, kept, attachments }: Unsent): string => {
  const why = /[.!?…]$/.test(reason) ? reason : `${reason}.`;
  const where = kept ? "Your prompt is in the composer." : "Your prompt is still in New session.";

  return [why, where, ...(attachments === 0 ? [] : ["Attach the files again."])].join(" ");
};
