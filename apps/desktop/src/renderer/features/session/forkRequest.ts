/**
 * Fork… from outside the session (its sidebar row's menu), 09-11: the session view answers the
 * request once its session has loaded, by opening its fork dialog or saying why it can't. A
 * request is never left waiting for a Turn to end, and leaving the view drops it.
 */
import { createMachineStore } from "@polaris/view-state";
import { Data } from "effect";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { createMachine, types } from "xstate";
import { showFailure } from "./dispatch.ts";
import { uiKey } from "./state.ts";

/** Whether the session view can fork now, and why not. */
export type ForkAbility = Data.TaggedEnum<{
  /** The session hasn't loaded: the request waits for it. */
  Loading: Record<never, never>;
  /** It can't load: its Host is away or no longer has it. */
  Gone: { readonly text: string };
  Can: Record<never, never>;
  NoFinishedTurn: Record<never, never>;
  UnknownHarness: { readonly harness: string };
  Unsupported: Record<never, never>;
}>;

export const ForkAbility = Data.taggedEnum<ForkAbility>();

export interface ForkInput {
  /** The session's Snapshot is in. */
  readonly loaded: boolean;
  /** Why it won't load (its Host's away line, or it left the Host's list); null while it may. */
  readonly gone: string | null;
  /** The session's Harness, when it is one this app knows. */
  readonly harness: string | null;
  readonly rawHarness: string;
  /** A Turn of the session is not working. */
  readonly finished: boolean;
  /** The Host advertises `session.fork`. */
  readonly capable: boolean;
}

/** The one decider of Fork: the header, a Turn's menu and the sidebar's request all read it. */
export const forkAbilityOf = (input: ForkInput): ForkAbility => {
  if (!input.loaded)
    return input.gone === null ? ForkAbility.Loading() : ForkAbility.Gone({ text: input.gone });

  if (!input.capable) return ForkAbility.Unsupported();

  if (input.harness === null) return ForkAbility.UnknownHarness({ harness: input.rawHarness });

  return input.finished ? ForkAbility.Can() : ForkAbility.NoFinishedTurn();
};

/** The toast's message when a request can't open the dialog; null while it can or is loading. */
export const forkRefusal = (ability: ForkAbility): string | null =>
  ForkAbility.$match(ability, {
    Loading: () => null,
    Gone: ({ text }) => text,
    Can: () => null,
    NoFinishedTurn: () => "No turn has finished yet. Fork once one does.",
    UnknownHarness: ({ harness }) => `This app can't start ${harness} sessions.`,
    Unsupported: () => "This host can't fork sessions.",
  });

interface ForkContext {
  readonly key: string | null;
}

const ask = ({ event }: { readonly event: { readonly key: string } }) => ({
  target: "requested" as const,
  context: { key: event.key },
});

const mine = ({
  context,
  event,
}: {
  readonly context: ForkContext;
  readonly event: { readonly key: string };
}) => (context.key === event.key ? { target: "none" as const, context: { key: null } } : undefined);

/** none → requested(key) → none, once that key's view answered it or was left. */
export const forkRequestMachine = createMachine({
  id: "forkRequest",
  schemas: {
    context: types<ForkContext>(),
    events: {
      request: types<{ readonly key: string }>(),
      answered: types<{ readonly key: string }>(),
      left: types<{ readonly key: string }>(),
    },
  },
  context: { key: null },
  initial: "none",
  states: {
    none: { on: { request: ask } },
    /** A newer request replaces it: the menu selected that session, so the user moved there. */
    requested: { on: { request: ask, answered: mine, left: mine } },
  },
});

export const forkRequests = createMachineStore(forkRequestMachine);

/** One request at a time, for the whole window. */
const SLOT = "fork";

export const requestFork = (hostKey: string, sessionId: string) =>
  forkRequests.send(SLOT, { type: "request", key: uiKey(hostKey, sessionId) });

/** Answers a request for `key` once `ability` is known: `open` runs only when it can fork. */
export const useForkRequest = (key: string, ability: ForkAbility, open: () => void) => {
  const snapshot = useSyncExternalStore(forkRequests.subscribe, () => forkRequests.get(SLOT));
  const mineNow = snapshot.matches("requested") && snapshot.context.key === key;

  // A request is answered once: a second run of this effect (StrictMode) finds it answered.
  useEffect(() => {
    if (!mineNow || ForkAbility.$is("Loading")(ability)) return;

    if (!forkRequests.step(SLOT, { type: "answered", key }).changed) return;
    const refusal = forkRefusal(ability);

    if (refusal === null) open();
    else showFailure("Couldn't fork", refusal);
  }, [mineNow, ability, key, open]);

  // The key whose request this view's last cleanup dropped, if any.
  const dropped = useRef<string | null>(null);

  // Leaving the view (or showing another session in it) before it loaded drops its request; the
  // same key set up again at once (StrictMode's remount) takes it back.
  useEffect(() => {
    if (dropped.current === key) forkRequests.send(SLOT, { type: "request", key });
    dropped.current = null;

    return () => {
      if (forkRequests.step(SLOT, { type: "left", key }).changed) dropped.current = key;
    };
  }, [key]);
};
