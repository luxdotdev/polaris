/**
 * ↑ in an empty composer takes back a message still waiting to send (`../model/recall.ts`):
 * sending the draft edits it, clearing the draft cancels it. Outbox follow-ups change here;
 * a shared queue's Turns change on the Host (EditQueuedTurn, CancelQueuedTurn). A steer is
 * asked back from its Harness (`recallSteer.ts`).
 */
import type { SessionId } from "@polaris/protocol";
import { useEffect } from "react";
import { Commands } from "../../../commands.ts";
import type { SessionModel } from "../../../store/sessionModel.ts";
import { send } from "../dispatch.ts";
import type { QueueViewer } from "../model/queue.ts";
import {
  clearRecalled,
  type Recallable,
  type RecallOutcome,
  recallables,
  sendRecalled,
  stillWaiting,
} from "../model/recall.ts";
import {
  dropOutgoing,
  patchOutgoing,
  patchSessionUi,
  readSessionUi,
  type StagedAttachment,
} from "../state.ts";
import { ASKING_CAPTION, recallSteer, TAKEN_IN_CAPTION } from "./recallSteer.ts";

export interface RecallInput {
  readonly hostKey: string;
  readonly uiKey: string;
  readonly sessionId: SessionId;
  readonly model: SessionModel;
  readonly viewer: QueueViewer;
  /** The Host takes steers back (capability `session.recall-steer`). */
  readonly steers: boolean;
}

export interface Recall {
  /** ↑ in the empty prompt: holds the newest waiting message and returns its text, or null. */
  readonly take: () => string | null;
  /** The draft changed: emptying it cancels the held message. */
  readonly onDraft: (draft: string) => void;
  /** ↵ or ⌘↵ with a message held: edits it with `text`; false when nothing is held. */
  readonly submit: (text: string) => boolean;
  /** Said under the composer while a message is held. */
  readonly caption: string | null;
}

/** Said in the composer's footer while ↑'s message is in the draft. */
export const EDITING_CAPTION = "Editing a queued message · clear to cancel";

const restore = (uiKey: string, text: string) => (ok: boolean) => {
  if (!ok) patchSessionUi(uiKey, (ui) => (ui.draft.trim() === "" ? { draft: text } : {}));
};

const apply = (
  input: RecallInput,
  outcome: RecallOutcome,
  extra: ReadonlyArray<StagedAttachment>
) => {
  const { hostKey, uiKey, sessionId } = input;

  const { target } = outcome;

  if (target.kind === "outbox") {
    if (outcome.kind === "cancel") return dropOutgoing(uiKey, target.id);

    // Files staged while editing go with it.
    return patchOutgoing(uiKey, target.id, (e) => ({
      text: outcome.kind === "edit" ? outcome.text : e.text,
      attachments: [...e.attachments, ...extra],
    }));
  }

  if (outcome.kind === "release") return;

  if (outcome.kind === "cancel")
    return void send(
      hostKey,
      Commands.CancelQueuedTurn({ sessionId, turnId: target.id }),
      "Couldn't cancel"
    );

  // Refused (it started meanwhile): the text goes back to the draft rather than disappear.
  void send(
    hostKey,
    Commands.EditQueuedTurn({ sessionId, turnId: target.id, prompt: outcome.text }),
    "Couldn't edit"
  ).then(restore(uiKey, outcome.text));
};

const listOf = (
  uiKey: string,
  queued: SessionModel["queuedTurns"],
  viewer: QueueViewer,
  steers: boolean
) => recallables({ outbox: readSessionUi(uiKey).outbox, queued: queued ?? [], viewer, steers });

const captionOf = (held: Recallable | null): string | null => {
  if (held === null) return null;

  if (held.kind !== "steer") return EDITING_CAPTION;

  return held.answer === "asking" ? ASKING_CAPTION : TAKEN_IN_CAPTION;
};

/** `held` and `outbox` are the session's UI state as rendered, so the hook follows them. */
export const useRecall = (
  input: RecallInput,
  held: Recallable | null,
  outbox: ReadonlyArray<unknown>
): Recall => {
  const { uiKey, model, viewer, steers } = input;
  const queued = model.queuedTurns;

  // The held message started, or was cancelled elsewhere: the draft is just a draft again.
  // A steer stays held until the Host answers, even once it lands.
  useEffect(() => {
    const now = readSessionUi(uiKey).recall;

    if (now === null || now.kind === "steer") return;

    if (stillWaiting(now, listOf(uiKey, queued, viewer, steers)) === null)
      patchSessionUi(uiKey, () => ({ recall: null }));
  }, [uiKey, held, outbox, queued, viewer, steers]);

  return {
    take: () => {
      const ui = readSessionUi(uiKey);

      if (ui.recall !== null || ui.draft.trim() !== "" || ui.attachments.length > 0) return null;
      const newest = listOf(uiKey, queued, viewer, steers)[0] ?? null;

      if (newest !== null) patchSessionUi(uiKey, () => ({ recall: newest }));

      if (newest?.kind === "steer") recallSteer(input, newest);

      return newest?.text ?? null;
    },
    onDraft: (draft) => {
      const held = readSessionUi(uiKey).recall;

      // A steer is already asked back: emptying the draft only lets it go.
      if (held?.kind === "steer") {
        if (draft.trim() === "") patchSessionUi(uiKey, () => ({ recall: null }));

        return;
      }

      const outcome = held === null ? null : clearRecalled(held, draft);

      if (outcome === null) return;
      patchSessionUi(uiKey, () => ({ recall: null }));
      apply(input, outcome, []);
    },
    submit: (text) => {
      const ui = readSessionUi(uiKey);

      if (ui.recall === null) return false;

      // A recalled steer's draft sends as any other: a steer while the Turn works, else a Turn.
      if (ui.recall.kind === "steer") {
        patchSessionUi(uiKey, () => ({ recall: null }));

        return false;
      }

      const outcome = sendRecalled(ui.recall, text);
      const takes = ui.recall.kind === "outbox";

      // A queued Turn's edit takes only its prompt: staged files stay in the composer.
      patchSessionUi(uiKey, (now) => ({
        recall: null,
        draft: "",
        attachments: takes ? [] : now.attachments,
      }));
      apply(input, outcome, takes ? ui.attachments : []);

      return true;
    },
    caption: captionOf(held),
  };
};
