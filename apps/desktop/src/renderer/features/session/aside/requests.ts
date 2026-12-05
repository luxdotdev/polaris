/**
 * Asking, stopping and clearing a session's Aside (ADR 0125). None touches the session's Turn
 * or queue; the answer arrives on the session's feed.
 */
import type { AsideEntryId, SessionId } from "@polaris/protocol";
import type { IpcError } from "../../../../shared/api.ts";
import { polaris } from "../../bridge.ts";
import { uiKey } from "../state.ts";
import { setOutputOpen } from "../output/open.ts";
import { refusalText } from "./model.ts";
import { asideUi, patchAsideUi } from "./state.ts";

export interface AsideTarget {
  readonly hostKey: string;
  readonly sessionId: SessionId;
  /** The Host's name, for what a refusal says. */
  readonly hostLabel: string;
}

const keyOf = (target: AsideTarget) => uiKey(target.hostKey, target.sessionId);

const refused = (target: AsideTarget, error: IpcError) => refusalText(error, target.hostLabel);

/** Shows Output on the Aside tab. */
export const showAside = (hostKey: string, sessionId: string) => {
  const key = uiKey(hostKey, sessionId);

  patchAsideUi(key, { shown: true, viewing: null });
  setOutputOpen(key, true);
};

/**
 * Asks in the open Aside. The tab's composer is emptied while asking; a refused question goes
 * back into it (`restore`) with why. `/btw` keeps its own draft instead.
 */
export const askAside = async (target: AsideTarget, question: string, restore = true) => {
  const key = keyOf(target);
  const text = question.trim();

  if (text === "" || asideUi(key).asking) return false;
  const draft = restore ? "" : asideUi(key).draft;

  patchAsideUi(key, { asking: true, refusal: null, viewing: null, draft });

  const result = await polaris().request("aside.ask", {
    hostKey: target.hostKey,
    sessionId: target.sessionId,
    question: text,
  });

  patchAsideUi(
    key,
    result.ok
      ? { asking: false }
      : { asking: false, refusal: refused(target, result.error), draft: restore ? text : draft }
  );

  return result.ok;
};

/** `/btw <question>` from the session's composer: the Aside tab shows, and it asks there. */
export const askFromComposer = (target: AsideTarget, question: string) => {
  showAside(target.hostKey, target.sessionId);

  return askAside(target, question, false);
};

export const stopAside = async (target: AsideTarget, entryId: AsideEntryId) => {
  const { hostKey, sessionId } = target;
  const result = await polaris().request("aside.stop", { hostKey, sessionId, entryId });

  if (!result.ok) patchAsideUi(keyOf(target), { refusal: refused(target, result.error) });
};

export const clearAside = async (target: AsideTarget) => {
  const { hostKey, sessionId } = target;

  patchAsideUi(keyOf(target), { refusal: null });
  const result = await polaris().request("aside.clear", { hostKey, sessionId });

  if (!result.ok) patchAsideUi(keyOf(target), { refusal: refused(target, result.error) });
};
