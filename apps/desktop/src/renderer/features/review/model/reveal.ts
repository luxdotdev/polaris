/**
 * Revealing a place in the diff (09-1, ADR 0145) as a pure decider: asked, then the model opens
 * the file, then the diff scrolls to it. One snapshot per open Review, dropped when it closes,
 * so a remounted pane or another Review never replays an old request.
 */
import type { TurnId } from "@polaris/protocol";
import { createMachineStore } from "@polaris/view-state";
import { useEffect, useSyncExternalStore } from "react";
import { createMachine, types } from "xstate";

interface Place {
  readonly path: string;
  readonly side: "new" | "old";
  readonly line: number;
  /** The Turn whose diff holds it: kept until that diff shows. Absent, any diff will do. */
  readonly turnId?: TurnId;
}

/** Asks the diff to show a place: the file opens and scrolls there. */
export interface RevealRequest extends Place {
  /** Bumped per request, so asking for the same place twice scrolls again. */
  readonly nonce: number;
}

interface RevealContext {
  readonly request: RevealRequest | null;
}

const ask = ({ event }: { readonly event: { readonly request: RevealRequest } }) => ({
  target: "asked" as const,
  context: { request: event.request },
});

const mine =
  (target: "opened" | "idle") =>
  ({
    context,
    event,
  }: {
    readonly context: RevealContext;
    readonly event: { readonly nonce: number };
  }) =>
    context.request?.nonce === event.nonce
      ? { target, context: target === "idle" ? { request: null } : context }
      : undefined;

/** The user picked a file: a pending reveal of another file is dropped, so it never scrolls later. */
const pickedOther = ({
  context,
  event,
}: {
  readonly context: RevealContext;
  readonly event: { readonly path: string };
}) =>
  context.request !== null && context.request.path !== event.path
    ? { target: "idle" as const, context: { request: null } }
    : undefined;

/** The user picked another Turn in the header: a pending reveal in this one is dropped. */
const turnedAway = ({
  context,
  event,
}: {
  readonly context: RevealContext;
  readonly event: { readonly turnId: TurnId | null };
}) =>
  context.request?.turnId !== undefined && context.request.turnId !== event.turnId
    ? { target: "idle" as const, context: { request: null } }
    : undefined;

export const revealMachine = createMachine({
  id: "reveal",
  schemas: {
    context: types<RevealContext>(),
    events: {
      reveal: types<{ readonly request: RevealRequest }>(),
      opened: types<{ readonly nonce: number }>(),
      scrolled: types<{ readonly nonce: number }>(),
      picked: types<{ readonly path: string }>(),
      turned: types<{ readonly turnId: TurnId | null }>(),
    },
  },
  context: { request: null },
  initial: "idle",
  states: {
    idle: { on: { reveal: ask } },
    /** The file may be closed, folded or (list-only) not shown: the model opens it. */
    asked: {
      on: {
        reveal: ask,
        opened: mine("opened"),
        scrolled: mine("idle"),
        picked: pickedOther,
        turned: turnedAway,
      },
    },
    /** Open: the diff scrolls once the file is drawn and expanded. */
    opened: {
      on: { reveal: ask, scrolled: mine("idle"), picked: pickedOther, turned: turnedAway },
    },
  },
});

export const reveals = createMachineStore(revealMachine);

let owner: string | null = null;

let nonce = 0;

/** A place asked of a Review that is not open yet; the next Review to open takes or drops it. */
let waiting: { readonly key: string; readonly place: Place } | null = null;

const send = (key: string, place: Place) => {
  nonce += 1;
  reveals.send(key, { type: "reveal", request: { ...place, nonce } });
};

/** Asks the open Review's diff to show `path:line`; nothing while no Review is open. */
export const revealInDiff = (path: string, line: number, side: "new" | "old" = "new") => {
  if (owner !== null) send(owner, { path, side, line });
};

/** As `revealInDiff`, for the Review of `subjectKey`: now when it is open, else once it opens. */
export const revealInReview = (subjectKey: string, place: Place) => {
  waiting = owner === subjectKey ? null : { key: subjectKey, place };

  if (owner === subjectKey) send(subjectKey, place);
};

const takeWaiting = (subjectKey: string) => {
  const asked = waiting;

  if (asked === null) return;

  if (asked.key === subjectKey) send(subjectKey, asked.place);
  // A tick later: Strict Mode closes and reopens the Review at once, and the reopened one asks.
  queueMicrotask(() => {
    if (waiting === asked) waiting = null;
  });
};

/** The Review for `subjectKey` is open; the returned close drops its pending reveal. */
export const openReveals = (subjectKey: string) => {
  owner = subjectKey;
  takeWaiting(subjectKey);

  return () => {
    if (owner === subjectKey) owner = null;
    reveals.forget(subjectKey);
  };
};

/**
 * Takes reveals for the open Review whatever its diff is doing, so one asked while it loads
 * runs once it's ready; dropped when the Review closes.
 */
export const useRevealOwner = (subjectKey: string) => {
  useEffect(() => {
    return openReveals(subjectKey);
  }, [subjectKey]);
};

/** Whether the diff on screen, `shownTurn`'s alone (null: another), is the one `request` waits for. */
export const revealsIn = (request: RevealRequest, shownTurn: TurnId | null) =>
  request.turnId === undefined || request.turnId === shownTurn;

/** The request this Review still has to open (`asked`) or scroll to (`opened`); null when none. */
export const useReveal = (subjectKey: string) =>
  useSyncExternalStore(reveals.subscribe, () => reveals.get(subjectKey));
