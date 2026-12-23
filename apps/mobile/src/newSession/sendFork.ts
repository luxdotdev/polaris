/**
 * Sends "Fork a turn" (ENG-1668): the ForkSession, then the prompt, if any, as the fork's first Turn.
 * Once the fork exists its thread takes a prompt that didn't go: a refused one in its composer, one
 * whose answer was lost as a failed send, to send again under the same command id.
 */
import {
  type Attachment,
  type Capability,
  Command,
  type CommandId,
  CommandRejected,
  type ModelId,
  NotFound,
  type ReasoningEffort,
  type SessionId,
} from "@polaris/protocol";
import { Data } from "effect";
import { Handoff } from "../thread/handoff.ts";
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
  readonly attachments: ReadonlyArray<Attachment>;
}

/** The fork exists but its prompt may not: what its thread is left with. */
export type Unsent = Data.TaggedEnum<{
  /** The Host refused it: why, and whether the fork's composer now holds the text. */
  Refused: { readonly reason: string; readonly kept: boolean; readonly attachments: number };
  /** The connection went before its answer: the Host may have it, so only its own id may go again. */
  Lost: {
    readonly text: string;
    readonly attachments: ReadonlyArray<Attachment>;
    readonly command: Command;
    readonly commandId: CommandId;
  };
}>;

export const Unsent = Data.taggedEnum<Unsent>();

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

  const turn = Command.cases.SendTurn.make({
    sessionId,
    prompt: text,
    attachments: attachments.map(({ id }) => id),
  });

  const turnCommandId = newCommandId();

  try {
    await api.dispatch(hostId, turnCommandId, turn);

    return null;
  } catch (failure) {
    // The refusals `dispatch` declares are the Host's own answer; anything else is a lost one.
    const refused = failure instanceof CommandRejected || failure instanceof NotFound;

    if (!refused)
      return Unsent.Lost({ text, attachments, command: turn, commandId: turnCommandId });

    const kept = await api.saveDraft(hostId, sessionId, prompt.text).then(
      () => true,
      () => false
    );

    return Unsent.Refused({ reason: failureText(failure), kept, attachments: attachments.length });
  }
};

/** Why the prompt was refused, then where it is. Drafts are text only. */
const refusedNotice = ({ reason, kept, attachments }: Data.TaggedEnum.Value<Unsent, "Refused">) => {
  const why = /[.!?…]$/.test(reason) ? reason : `${reason}.`;
  const where = kept ? "Your prompt is in the composer." : "Your prompt is still in New session.";

  return [
    `Couldn't send the prompt: ${why}`,
    where,
    ...(attachments === 0 ? [] : ["Attach the files again."]),
  ].join(" ");
};

/** What the fork's own thread shows of it, so nothing is said over whatever screen is in front. */
export const handoffOf = Unsent.$match({
  Refused: (refused): Handoff => Handoff.Notice({ text: refusedNotice(refused) }),
  Lost: ({ _tag, ...sent }): Handoff => Handoff.LostSend(sent),
});
