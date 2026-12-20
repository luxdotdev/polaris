/**
 * What the shell draws for a posture and the route on top (DESIGN.md, iPhone Duo). The route
 * never changes with the posture: folding, half-folding and unfolding only rearrange it, so the
 * focus stays where it was. Pure.
 */
import type { Route } from "../navigation/route.ts";
import type { Posture, Rect } from "./posture.ts";

export type Arrangement =
  /** The iPhone app, unchanged. */
  | { readonly kind: "single" }
  /** MR-3a–3c: the thread in the first pane, its Output in the second. */
  | { readonly kind: "output"; readonly first: Rect; readonly second: Rect }
  /** Unfolded on a screen with no second pane of its own: it keeps the first pane. */
  | { readonly kind: "aside"; readonly first: Rect; readonly second: Rect }
  /** D7: the thread above the fold, its composer and the keyboard below. */
  | { readonly kind: "laptop"; readonly bottom: Rect; readonly division: Rect }
  /** D8: the sky above the fold, needs you below. */
  | {
      readonly kind: "monitor";
      readonly top: Rect;
      readonly bottom: Rect;
      readonly division: Rect;
    };

const SINGLE: Arrangement = { kind: "single" };

/** A constellation screen on the stack and the Lead's agent session it draws as its thread. */
export interface LeadThread {
  readonly hostId: string;
  readonly constellationId: string;
  readonly sessionId: string;
}

/**
 * The Route the shell arranges by: `top`, except that a constellation is its Lead's thread once
 * its screen says which agent session that is (MR-2a), so it gets the thread's Output.
 */
export const frontOf = (top: Route, leads: ReadonlyArray<LeadThread>): Route => {
  if (top.screen !== "constellation") return top;

  const lead = leads.find(
    (shown) => shown.hostId === top.hostId && shown.constellationId === top.constellationId
  );

  return lead === undefined
    ? top
    : { screen: "thread", hostId: lead.hostId, sessionId: lead.sessionId };
};

export const arrangementOf = (posture: Posture, top: Route): Arrangement => {
  if (posture.kind === "folded") return SINGLE;

  if (posture.kind === "halfFolded") {
    if (top.screen === "thread")
      return { kind: "laptop", bottom: posture.bottom, division: posture.division };

    return top.screen === "tabs"
      ? { kind: "monitor", top: posture.top, bottom: posture.bottom, division: posture.division }
      : SINGLE;
  }

  if (top.screen === "thread")
    return { kind: "output", first: posture.first, second: posture.second };

  return { kind: "aside", first: posture.first, second: posture.second };
};

/**
 * The laptop's composer area: from the fold down to the keyboard (or the home indicator), so the
 * transcript ends at the fold and the composer sits under it.
 */
export const composerMinHeight = (
  bottom: Rect,
  division: Rect,
  keyboard: number,
  bottomInset: number
): number => Math.max(0, bottom.height + division.height - Math.max(keyboard, bottomInset));

/** The second pane sits below the first: a tall window, where the crease runs across. */
export const stacked = (first: Rect, second: Rect): boolean => second.y >= first.y + first.height;
