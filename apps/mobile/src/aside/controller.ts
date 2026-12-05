/**
 * The Aside sheet's calls, outside React: asks (the question waits in the sheet's field until the
 * Host takes it), Stop and Clear, and why the last one failed. The Asides come from the thread.
 */
import type { AsideEntryId, SessionId } from "@polaris/protocol";
import { Effect } from "effect";
import { asideCommand } from "./model.ts";
import { AsideFailure, type AsideSource } from "./source.ts";

export interface AsideState {
  /** The sheet's follow-up field; a refused question comes back to it. */
  readonly draft: string;
  /** An ask is on its way to the Host. */
  readonly asking: boolean;
  /** Why the last ask, stop or clear failed; cleared by the next one. */
  readonly failure: AsideFailure | null;
}

export interface AsideController {
  readonly get: () => AsideState;
  readonly subscribe: (listener: () => void) => () => void;
  readonly type: (text: string) => void;
  /** Asks `question`, or the field's text; true once the Host took it. */
  readonly ask: (question?: string) => Promise<boolean>;
  readonly stop: (entryId: AsideEntryId) => Promise<void>;
  readonly clear: () => Promise<void>;
}

const initial: AsideState = { draft: "", asking: false, failure: null };

/** Where the Host has no Asides, or a Share doesn't allow them. */
const unavailable = new AsideFailure({ message: "unsupported", refused: null, unsupported: true });

export const openAsides = (source: AsideSource | null, sessionId: SessionId): AsideController => {
  let state = initial;
  const listeners = new Set<() => void>();

  const set = (patch: Partial<AsideState>) => {
    state = { ...state, ...patch };
    listeners.forEach((listener) => listener());
  };

  /** Runs a call; answers its failure, or null. */
  const call = async <A>(
    run: (asides: AsideSource) => Effect.Effect<A, AsideFailure>
  ): Promise<AsideFailure | null> => {
    if (source === null) return unavailable;

    return Effect.runPromise(
      Effect.match(run(source), { onFailure: (failure) => failure, onSuccess: () => null })
    );
  };

  const ask = async (question = state.draft) => {
    const text = question.trim();

    if (text === "" || state.asking) return false;
    set({ asking: true, failure: null, draft: "" });
    const failure = await call((asides) => asides.ask(sessionId, text));

    // A refused question goes back to the field, unless something else was typed meanwhile.
    set({
      asking: false,
      failure,
      draft: failure === null || state.draft !== "" ? state.draft : text,
    });

    return failure === null;
  };

  const settle = async (run: (asides: AsideSource) => Effect.Effect<void, AsideFailure>) => {
    set({ failure: null });
    const failure = await call(run);

    if (failure !== null) set({ failure });
  };

  return {
    get: () => state,
    subscribe: (listener) => {
      listeners.add(listener);

      return () => listeners.delete(listener);
    },
    type: (draft) => set({ draft }),
    ask,
    stop: (entryId) => settle((asides) => asides.stop(sessionId, entryId)),
    clear: () => settle((asides) => asides.clear(sessionId)),
  };
};

/** The thread's side of `/btw`: what the composer holds and how to change it. */
export interface ComposerPort {
  readonly text: () => string;
  readonly type: (text: string) => void;
}

/**
 * Send in the thread composer: `/btw <question>` asks in the Aside instead of the session, and
 * the composer empties. False when the text isn't `/btw`; the Turn and its queue are untouched.
 */
export const askFromComposer = (composer: ComposerPort, asides: AsideController): boolean => {
  const question = asideCommand(composer.text());

  if (question === null) return false;
  composer.type("");

  if (question !== "") void asides.ask(question);

  return true;
};
