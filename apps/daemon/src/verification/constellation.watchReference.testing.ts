import type { ConstellationEvent } from "@polaris/protocol";
import type { Reference } from "./constellation.reference.testing.ts";

/** The reason names the closing state; the wire's "canceled" is reserved and never emitted. */
export const releaseNavigator = (
  ref: Reference,
  sessionId: string,
  reason: string,
  finalWatch: boolean
) => {
  if (ref.navigator !== sessionId) throw new Error("reference: released a session not attached");

  if (reason !== ref.state) throw new Error("reference: release reason is not the closing state");
  ref.navigator = null;

  if (finalWatch) ref.finalNavigator = sessionId;
  else {
    ref.unwatched.clear();
    ref.routed.clear();
    ref.navigatorSignals.clear();
  }
};

type Watched = Extract<ConstellationEvent, { _tag: "NavigatorWatched" }>;

const spendPage = (ref: Reference, { leadTurnIds, more, prefix }: Watched) => {
  if (more !== true) {
    if (new Set(leadTurnIds).size !== ref.unwatched.size)
      throw new Error("reference: a complete Watch covers its whole window, once");
    ref.routed.clear();
    ref.finalNavigator = null;
    ref.navigatorSignals.clear();

    return;
  }

  if (prefix === undefined) throw new Error("reference: partial Watch without coverage");

  for (const key of prefix.questionKeys) ref.routed.delete(key);

  for (const revision of prefix.signalRevisions) ref.navigatorSignals.delete(revision);
};

/** A Watch covers the page it receipted, leaving every unlisted item pending. */
export const coverReferenceWatch = (
  ref: Reference,
  event: Extract<ConstellationEvent, { _tag: "NavigatorWatched" }>
) => {
  const { leadTurnIds: turns, navigatorSessionId } = event;

  if ((ref.navigator ?? ref.finalNavigator) !== navigatorSessionId)
    throw new Error("reference: Watch Turn without its Navigator");

  if (
    turns.length === 0 &&
    ref.routed.size === 0 &&
    ref.finalNavigator === null &&
    ref.navigatorSignals.size === 0
  )
    throw new Error("reference: a Watch Turn with nothing pending");

  spendPage(ref, event);

  ref.externalUpdate = false;

  for (const turn of turns) {
    if (!ref.unwatched.delete(turn)) throw new Error("reference: Lead Turn watched twice");
    ref.watched.add(turn);
  }
};
