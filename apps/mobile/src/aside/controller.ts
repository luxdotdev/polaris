/**
 * The Aside sheet's calls, outside React: asks (the question waits in the sheet's field until the
 * Host takes it), Stop and Clear, and why the last one failed. The Asides come from the thread.
 */
import { ASIDE_SLASH_COMMAND, type AsideEntryId, type SessionId } from "@polaris/protocol";
import { Effect } from "effect";
import { initialTransition, transition } from "xstate";
import { asideCommand } from "./model.ts";
import { sheetMachine, type SheetEvent, type SheetSnapshot } from "./sheetMachine.ts";
import { AsideFailure, type AsideSource } from "./source.ts";

/** Why a call failed, and the entry that was answering when it was made (null for none). */
export interface AsideFailed {
  readonly reason: AsideFailure;
  readonly during: AsideEntryId | null;
}

export interface AsideState {
  /** The sheet's follow-up field; a refused question comes back to it. */
  readonly draft: string;
  /** The question on its way to the Host; null when none is. */
  readonly asking: string | null;
  /** Why the last ask, stop or clear failed; cleared by the next one and by the Host going away. */
  readonly failure: AsideFailed | null;
  /** Whether the sheet is open, and Earlier with it. */
  readonly sheet: SheetSnapshot;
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
  /** The sheet opens, closes or toggles Earlier: `/btw`, the header's pill, the sheet itself. */
  readonly sheet: (event: SheetEvent) => void;
  readonly stop: (entryId: AsideEntryId) => Promise<void>;
  /** Clears the open Aside; `answering` is the entry answering as Clear was pressed. */
  readonly clear: (answering?: AsideEntryId | null) => Promise<void>;
  /** The Host went away: a failure from before says nothing of the Host that comes back. */
  readonly dismiss: () => void;
}

export const idleAsides: AsideState = {
  draft: "",
  asking: null,
  failure: null,
  sheet: initialTransition(sheetMachine)[0],
};

/** Where the Host has no Asides, or a Share doesn't allow them. */
const unavailable = new AsideFailure({ message: "unsupported", refused: null, unsupported: true });

export const openAsides = (source: AsideSource | null, sessionId: SessionId): AsideController => {
  let state = idleAsides;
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

    if (text === "" || state.asking !== null) return false;
    set({ asking: text, failure: null, draft: question === state.draft ? "" : state.draft });
    const failure = await call((asides) => asides.ask(sessionId, text));
    set({ asking: null, failure: failure === null ? null : { reason: failure, during: null } });

    if (failure !== null) restore(text);

    return failure === null;
  };

  const settle = async (
    during: AsideEntryId | null,
    run: (asides: AsideSource) => Effect.Effect<void, AsideFailure>
  ) => {
    set({ failure: null });
    const failure = await call(run);

    if (failure !== null) set({ failure: { reason: failure, during } });

    return failure === null;
  };

  const sheet = (event: SheetEvent) => {
    const next = transition(sheetMachine, state.sheet, event)[0];

    if (next.value !== state.sheet.value || next.context !== state.sheet.context)
      set({ sheet: next });
  };

  return {
    get: () => state,
    subscribe: (listener) => {
      listeners.add(listener);

      return () => listeners.delete(listener);
    },
    type: (draft) => set({ draft }),
    ask,
    sheet,
    stop: async (entryId) => {
      await settle(entryId, (asides) => asides.stop(sessionId, entryId));
    },
    clear: async (answering = null) => {
      if (await settle(answering, (asides) => asides.clear(sessionId))) sheet({ type: "cleared" });
    },
    dismiss: () => {
      if (state.failure !== null) set({ failure: null });
    },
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
  asides.sheet({ type: "open" });

  if (question !== "" && (answering || asides.get().asking !== null)) return "busy";
  composer.type("");

  if (question !== "")
    void asides.ask(question, (refused) => {
      if (composer.text().trim() === "") composer.type(`/${ASIDE_SLASH_COMMAND} ${refused}`);
    });

  return "asked";
};
