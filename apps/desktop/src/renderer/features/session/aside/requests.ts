/**
 * Asking, stopping and clearing a session's Aside (ADR 0125). None touches the session's Turn
 * or queue; the answer arrives on the session's feed.
 */
import type { AsideEntryId, SessionId } from "@polaris/protocol";
import { type ActionSnapshot, createActionStore } from "@polaris/view-state";
import { Option, Predicate } from "effect";
import { useSyncExternalStore } from "react";
import type { IpcError, RequestOutput } from "../../../../shared/api.ts";
import { polaris } from "../../bridge.ts";
import { uiKey } from "../state.ts";
import { pickTab } from "../output/front/index.ts";
import { setOutputOpen } from "../output/open.ts";
import { refusalText } from "./model.ts";
import { asideUi, patchAsideUi } from "./state.ts";
import type { SessionAside } from "../../../store/sessionAsides.ts";
import type { AsideComposerView } from "./view.ts";

type AskAnswer = RequestOutput<"aside.ask">;

export interface AsideTarget {
  readonly hostKey: string;
  readonly sessionId: SessionId;
  /** The Host's name, for what a refusal says. */
  readonly hostLabel: string;
}

const keyOf = (target: AsideTarget) => uiKey(target.hostKey, target.sessionId);

const refused = (target: AsideTarget, error: IpcError) => refusalText(error, target.hostLabel);

/** Picks the Aside tab, on its open Aside. */
export const pickAside = (hostKey: string, sessionId: string) =>
  pickTab(hostKey, sessionId, "aside");

/** Shows Output on the Aside tab. */
export const showAside = (hostKey: string, sessionId: string) => {
  pickAside(hostKey, sessionId);
  setOutputOpen(uiKey(hostKey, sessionId), true);
};

/** One `aside.ask` per session (its `uiKey`); a throw or rejection fails it, never stays pending. */
export const asks = createActionStore<AskAnswer, IpcError>({
  defect: (cause) => ({
    code: "Unknown",
    message: cause instanceof Error ? cause.message : String(cause),
  }),
});

/** An ask is on its way, or the host took it and its entry isn't on the feed yet (no second ask). */
export const askingOf = (
  ask: ActionSnapshot<AskAnswer, IpcError>,
  asides: ReadonlyArray<SessionAside>
): boolean => {
  if (ask.value === "pending") return true;

  if (ask.value !== "done") return false;
  const taken = Option.getOrNull(ask.context.value)?.entryId;

  return !asides.some((a) => a.entries.some((e) => e.id === taken));
};

export const useAsideAsk = (key: string) =>
  useSyncExternalStore(asks.subscribe, () => asks.get(key));

const ask = async (target: AsideTarget, text: string, restore: boolean) => {
  const key = keyOf(target);
  const draft = restore ? "" : asideUi(key).draft;

  const run = asks.run(key, async () => {
    patchAsideUi(key, { refusal: null, viewing: null, draft });

    return polaris().request("aside.ask", {
      hostKey: target.hostKey,
      sessionId: target.sessionId,
      question: text,
    });
  });

  const result = Option.getOrNull(await run);

  if (result === null) return false;

  if (!result.ok) {
    // Back into the composer only if nothing was typed there since.
    const back = restore && asideUi(key).draft === draft ? text : asideUi(key).draft;

    patchAsideUi(key, { refusal: refused(target, result.error), draft: back });
  }

  return result.ok;
};

/**
 * Asks in the open Aside, only while its composer is Ready. The tab's composer is emptied while
 * asking; a refused question goes back into it with why. `/btw` keeps its own draft instead.
 */
export const askAside = (
  target: AsideTarget,
  question: string,
  composer: AsideComposerView,
  restore = true
) => {
  const text = question.trim();

  if (text === "" || !Predicate.isTagged(composer, "Ready")) return Promise.resolve(false);

  return ask(target, text, restore);
};

/**
 * `/btw <question>` from the session's composer: the Aside tab shows and it asks there; true once
 * the host took it. A host without Asides is refused here, with why; away or answering sends nothing.
 */
export const askFromComposer = async (
  target: AsideTarget,
  question: string,
  available: boolean | AsideComposerView
) => {
  showAside(target.hostKey, target.sessionId);
  const composer = available === true || available === false ? null : available;

  if (available === false || (composer !== null && Predicate.isTagged(composer, "Unsupported"))) {
    patchAsideUi(keyOf(target), {
      refusal: refused(target, { code: "Unsupported", message: "session.asides" }),
    });

    return false;
  }

  if (composer !== null) return askAside(target, question, composer, false);
  const text = question.trim();

  return text === "" ? false : ask(target, text, false);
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
