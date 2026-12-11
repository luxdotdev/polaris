/**
 * Runs a Request Send through the keyed action store and reconciles any Send picked from the
 * send log so an in-flight Send never clobbers a newly picked row (08-1).
 */
import type { Send } from "@polaris/protocol";
import type { ActionSnapshot, Outcome } from "@polaris/view-state";
import { Option } from "effect";
import type { IpcError } from "../../../../shared/api.ts";
import { runSend, sendKey } from "./send.ts";
import { clearSendLogSelection } from "./sendLogView.ts";
import type { RequestsSessionKey } from "./session.ts";
import { clearPickedSend, pickedSend, type RequestsView } from "./store.ts";

/** Runs `task` for one Request, ignoring re-entry while pending and keeping log picks consistent. */
export const dispatchSend = async (
  at: RequestsSessionKey,
  requestKey: string,
  task: () => Promise<Outcome<Send, IpcError>>
): Promise<Option.Option<Outcome<Send, IpcError>>> => {
  // The slot, not the key: a save or rename mid-flight re-keys the Request but keeps its slot.
  const slot = sendKey(at, requestKey);
  const pickedBefore = pickedSend(at, slot);
  const outcome = await runSend(at, requestKey, task);

  if (Option.isNone(outcome)) return outcome;

  if (outcome.value.ok && pickedSend(at, slot) === pickedBefore) {
    clearPickedSend(at, slot);
    clearSendLogSelection(at);
  }

  return outcome;
};

/** The Send shown in the send pane for a `sendKey` slot: a send-log pick, else its last Send. */
export const shownSend = (
  view: RequestsView,
  snap: ActionSnapshot<Send, IpcError> | null,
  slot: string | null
): Send | null => {
  if (slot === null) return null;

  return (
    view.picked[slot] ??
    (snap === null ? null : Option.getOrNull(snap.context.value)) ??
    view.picked["*"] ??
    null
  );
};
