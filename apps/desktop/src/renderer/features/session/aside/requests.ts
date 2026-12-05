/**
 * Asking, stopping and clearing a session's Aside (ADR 0125). None touches the session's Turn
 * or queue; the answer arrives on the session's feed.
 */
import type { AsideEntryId, SessionId } from "@polaris/protocol";
import type { IpcError } from "../../../../shared/api.ts";
import { polaris } from "../../bridge.ts";
import { setDataOutputShown } from "../../data/output/index.ts";
import { setTracesOutputShown } from "../../traces/output/index.ts";
import { showSubagent, uiKey } from "../state.ts";
import { leaveBrowser } from "../output/browser.ts";
import { setOutputOpen } from "../output/open.ts";
import { leaveSimulator } from "../output/simulator.ts";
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

/** Picks the Aside tab: it leaves every other Output tab, which would draw over it. */
export const pickAside = (hostKey: string, sessionId: string) => {
  const key = uiKey(hostKey, sessionId);

  showSubagent(key, null);
  leaveBrowser(hostKey, sessionId);
  leaveSimulator(hostKey, sessionId);
  setDataOutputShown(key, false);
  setTracesOutputShown(key, false);
  patchAsideUi(key, { shown: true, viewing: null });
};

/** Shows Output on the Aside tab. */
export const showAside = (hostKey: string, sessionId: string) => {
  pickAside(hostKey, sessionId);
  setOutputOpen(uiKey(hostKey, sessionId), true);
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

  if (result.ok) patchAsideUi(key, { asking: false });
  else {
    // Back into the composer only if nothing was typed there since.
    const back = restore && asideUi(key).draft === draft ? text : asideUi(key).draft;

    patchAsideUi(key, { asking: false, refusal: refused(target, result.error), draft: back });
  }

  return result.ok;
};

/**
 * `/btw <question>` from the session's composer: the Aside tab shows and it asks there; true once
 * the Host took it. A Host without Asides (`available` false) is refused here, with why.
 */
export const askFromComposer = async (
  target: AsideTarget,
  question: string,
  available: boolean
) => {
  showAside(target.hostKey, target.sessionId);

  if (available) return askAside(target, question, false);
  patchAsideUi(keyOf(target), {
    refusal: refused(target, { code: "Unsupported", message: "session.asides" }),
  });

  return false;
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
