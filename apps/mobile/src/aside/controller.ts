/**
 * The Aside sheet's calls, outside React: asks (the question waits in the sheet's field until the
 * Host takes it), Stop and Clear, and why the last one failed. The Asides come from the thread.
 */
import { ASIDE_SLASH_COMMAND, type AsideEntryId, type SessionId } from "@polaris/protocol";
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
  /** Counts `/btw`s from the thread composer: the sheet opens on each. */
  readonly shown: number;
}

export interface AsideController {
  readonly get: () => AsideState;
  readonly subscribe: (listener: () => void) => () => void;
  readonly type: (text: string) => void;
  /**
   * Asks `question`, or the field's text; true once the Host took it. A refused question goes to
   * `restore`, or back to the field by default.
   */
  readonly ask: (question?: string, restore?: (question: string) => void) => Promise<boolean>;
  /** The sheet opens: `/btw` in the thread composer. */
  readonly show: () => void;
  readonly stop: (entryId: AsideEntryId) => Promise<void>;
  readonly clear: () => Promise<void>;
}

const initial: AsideState = { draft: "", asking: false, failure: null, shown: 0 };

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

  /** A refused question goes back to the field, unless something else was typed meanwhile. */
  const toField = (text: string) => {
    if (state.draft === "") set({ draft: text });
  };

  const ask = async (question = state.draft, restore = toField) => {
    const text = question.trim();

    if (text === "" || state.asking) return false;
    set({ asking: true, failure: null, draft: question === state.draft ? "" : state.draft });
    const failure = await call((asides) => asides.ask(sessionId, text));
    set({ asking: false, failure });

    if (failure !== null) restore(text);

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
    show: () => set({ shown: state.shown + 1 }),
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
 * Send, steer or queue in the thread composer with `/btw <question>`: asks in the Aside, never the
 * session, and opens the sheet. `busy` while the Aside can't take a question: the text stays.
 */
export const askFromComposer = (
  composer: ComposerPort,
  asides: AsideController,
  answering: boolean
): "not-aside" | "asked" | "busy" => {
  const question = asideCommand(composer.text());

  if (question === null) return "not-aside";
  asides.show();

  if (question !== "" && (answering || asides.get().asking)) return "busy";
  composer.type("");

  if (question !== "")
    void asides.ask(question, (refused) => {
      if (composer.text().trim() === "") composer.type(`/${ASIDE_SLASH_COMMAND} ${refused}`);
    });

  return "asked";
};
