/**
 * Older Turns (H-TRUTH's `session.turns`): the session feed opens with the last
 * 20 Turns; reaching the top of the list asks the Host for the 20 before them and
 * merges them into the store's model (`withOlderTurns`). A page that begins inside a
 * Turn (with a Turn the Harness started) fetches the page before it at once. A Snapshot after a
 * reconnect replaces the model, so paged Turns are fetched again when needed.
 *
 * Each session's paging is its own machine (10-2, ADR 0145), outside the Transcript, so a
 * session shown in its place never inherits another's loading or failed row.
 */
import type { SessionId } from "@polaris/protocol";
import { createMachineStore } from "@polaris/view-state";
import { useCallback, useEffect, useSyncExternalStore } from "react";
import { createMachine, types } from "xstate";
import type { StoreApi } from "zustand/vanilla";
import { useConnection } from "../../shell/hooks.ts";
import { withOlderTurns } from "../../store/sessionModel.ts";
import { type AppState, sessionKey } from "../../store/store.ts";
import type { TurnView } from "../../store/sessionModel.ts";
import { polaris } from "../bridge.ts";
import type { OlderState } from "./model/conversation.ts";
import { continuesOlder } from "./model/turnGroups.ts";

/** Turns per page, as the feed's first page. */
export const OLDER_PAGE = 20;

export interface OlderTurns {
  /** The list's opening row state; null when there is nothing older to load. */
  readonly state: OlderState | null;
  readonly load: () => void;
}

interface OlderContext {
  /** The first index a page was asked before; its reply counts only while it is the one asked. */
  readonly asked: number | null;
  /** The first index at which the Host said nothing older remains. */
  readonly exhausted: number | null;
}

type Reply = { readonly asked: number };

/** `load` is the user's or the list's; `auto` is the split Turn's own ask, from idle only. */
export type OlderAsk = "load" | "auto";

const settle =
  (target: "idle" | "failed") =>
  ({
    context,
    event,
  }: {
    readonly context: OlderContext;
    readonly event: Reply & { readonly exhausted?: number | null };
  }) =>
    context.asked === event.asked
      ? {
          target,
          context: { asked: null, exhausted: event.exhausted ?? context.exhausted },
        }
      : undefined;

const ask = ({ context, event }: { readonly context: OlderContext; readonly event: Reply }) => ({
  target: "loading" as const,
  context: { ...context, asked: event.asked },
});

/** idle ⇄ loading → idle | failed, per session; `exhausted` records where history ends. */
export const olderMachine = createMachine({
  id: "olderTurns",
  schemas: {
    context: types<OlderContext>(),
    events: {
      load: types<Reply>(),
      auto: types<Reply>(),
      loaded: types<Reply & { readonly exhausted: number | null }>(),
      failed: types<Reply>(),
    },
  },
  context: { asked: null, exhausted: null },
  initial: "idle",
  states: {
    idle: { on: { load: ask, auto: ask } },
    /** One page at a time per session; a second load waits for this reply. */
    loading: { on: { loaded: settle("idle"), failed: settle("failed") } },
    /** Retry is the user's: the auto-load at a split Turn runs only from idle. */
    failed: { on: { load: ask } },
  },
});

export const olderPages = createMachineStore(olderMachine);

const firstIndex = (turns: ReadonlyArray<TurnView>) => turns[0]?.turn.index ?? 0;

/** Asks for the page before `first`; the reply merges into the model only while it still starts there. */
export const loadOlder = (
  store: StoreApi<AppState>,
  at: { readonly hostKey: string; readonly sessionId: SessionId; readonly first: number },
  how: OlderAsk = "load"
) => {
  const { hostKey, sessionId, first } = at;
  const key = sessionKey(hostKey, sessionId);

  // Null once a Snapshot replaced the model: a reply, page or failure, no longer concerns it.
  const stillAt = () => {
    const model = store.getState().sessions[key];

    return model === undefined || firstIndex(model.turns) !== first ? null : model;
  };

  const fail = () =>
    olderPages.send(
      key,
      stillAt() === null
        ? { type: "loaded", asked: first, exhausted: null }
        : { type: "failed", asked: first }
    );

  if (!olderPages.send(key, { type: how, asked: first })) return;
  void polaris()
    .request("session.turns", { hostKey, sessionId, beforeIndex: first, limit: OLDER_PAGE })
    .then((result) => {
      if (!result.ok) {
        fail();

        return;
      }

      const page = result.value;
      const model = stillAt();

      if (model === null) {
        olderPages.send(key, { type: "loaded", asked: first, exhausted: null });

        return;
      }

      store.setState((s) => ({
        sessions: { ...s.sessions, [key]: withOlderTurns(model, page) },
      }));
      olderPages.send(key, {
        type: "loaded",
        asked: first,
        exhausted: page.hasMore ? null : (page.turns[0]?.turn.index ?? first),
      });
    })
    .catch(fail);
};

export const useOlderTurns = (input: {
  readonly hostKey: string;
  readonly sessionId: SessionId;
  readonly turns: ReadonlyArray<TurnView>;
  /** The Host advertises `session.turn-paging`. */
  readonly enabled: boolean;
}): OlderTurns => {
  const { hostKey, sessionId, turns, enabled } = input;
  const { store } = useConnection();
  const key = sessionKey(hostKey, sessionId);
  const snapshot = useSyncExternalStore(olderPages.subscribe, () => olderPages.get(key));
  const first = firstIndex(turns);
  const more = enabled && first > 0 && snapshot.context.exhausted !== first;
  const state: OlderState = snapshot.value;

  const load = useCallback(() => {
    if (more) loadOlder(store, { hostKey, sessionId, first });
  }, [more, store, hostKey, sessionId, first]);

  const partial = more && continuesOlder(turns);

  // A shown Turn split by the page boundary is completed before it is counted or numbered;
  // the machine takes `auto` from idle only, so a failed page waits for Retry.
  useEffect(() => {
    if (partial) loadOlder(store, { hostKey, sessionId, first }, "auto");
  }, [partial, state, store, hostKey, sessionId, first]);

  return { state: more ? state : null, load };
};
