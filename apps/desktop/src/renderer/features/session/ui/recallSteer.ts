/**
 * ↑ on a steer that hasn't landed asks its Harness for it back (`RecallSteer`, ENG-1136). Its text
 * is in the draft at once; withdrawn, its attachments follow and its bubble goes. Taken in, the
 * agent reads it anyway, so the draft is labelled as a correction.
 */
import type { SessionId } from "@polaris/protocol";
import { Commands } from "../../../commands.ts";
import { dispatch, type Sent, showRefusal } from "../dispatch.ts";
import type { Recallable } from "../model/recall.ts";
import { patchSessionUi, type SessionUi } from "../state.ts";

export type HeldSteer = Extract<Recallable, { readonly kind: "steer" }>;

/** Said under the composer while the Host answers. */
export const ASKING_CAPTION = "Taking the steer back…";

/** Said under the composer when the agent read the steer before it could come back. */
export const TAKEN_IN_CAPTION = "Already taken in · send as a correction";

/** Said under the steer's bubble while the Host answers. */
export const TAKING_BACK = "Taking back…";

export const REFUSED_TITLE = "Couldn't take the steer back";

const holds = (ui: SessionUi, steer: HeldSteer) =>
  ui.recall?.kind === "steer" && ui.recall.id === steer.id;

/** The Host's answer, applied to the session's UI as it is now (the draft may have moved on). */
export const answered = (uiKey: string, steer: HeldSteer, sent: Sent): void => {
  if (!sent.ok) {
    patchSessionUi(uiKey, (ui) => (holds(ui, steer) ? { recall: null } : {}));

    return;
  }

  if (sent.recall === "withdrawn") {
    patchSessionUi(uiKey, (ui) => {
      const outbox = ui.outbox.filter((e) => e.id !== steer.id);

      if (!holds(ui, steer)) return { outbox };
      const carried = ui.outbox.find((e) => e.id === steer.id)?.attachments ?? [];

      return { outbox, recall: null, attachments: [...ui.attachments, ...carried] };
    });

    return;
  }

  // Taken in, or a retried recall whose answer is gone: the agent may have read it.
  patchSessionUi(uiKey, (ui) =>
    holds(ui, steer) ? { recall: { ...steer, answer: "taken-in" } } : {}
  );
};

export const recallSteer = (
  target: { readonly hostKey: string; readonly uiKey: string; readonly sessionId: SessionId },
  steer: HeldSteer
) =>
  void dispatch(
    target.hostKey,
    Commands.RecallSteer({ sessionId: target.sessionId, steerId: steer.commandId })
  ).then((sent) => {
    answered(target.uiKey, steer, sent);

    if (!sent.ok) showRefusal(REFUSED_TITLE, sent.error, target.hostKey);
  });
