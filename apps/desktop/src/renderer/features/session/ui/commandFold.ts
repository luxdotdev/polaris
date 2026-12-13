/**
 * When a finished command's output may fold (11-7, `model/collapse.ts`): at once for one done
 * when first shown; for one seen finishing, after the delay and once the pointer has left it.
 * Kept per command outside the row, deadline included, so a row scrolled out and back keeps its
 * place; a row leaving the screen takes the pointer with it.
 */
import { createMachineStore } from "@polaris/view-state";
import { useEffect, useLayoutEffect, useSyncExternalStore } from "react";
import { createMachine, types } from "xstate";
import { COLLAPSE_DELAY_MS } from "../model/collapse.ts";

export type FoldEvent =
  /** Shown, done or not; `at` is when, so a fold seen finishing knows its deadline. */
  | { readonly type: "seen"; readonly done: boolean; readonly at: number }
  | { readonly type: "elapsed" }
  | { readonly type: "enter" }
  | { readonly type: "leave" };

interface FoldContext {
  readonly hovered: boolean;
  /** When the delay passes for a fold seen finishing; null before. */
  readonly due: number | null;
}

/** Where the pointer is, kept while the fold still waits on it. */
const hover = {
  enter: ({ context }: { readonly context: FoldContext }) =>
    context.hovered ? undefined : { context: { ...context, hovered: true } },
  leave: ({ context }: { readonly context: FoldContext }) =>
    context.hovered ? { context: { ...context, hovered: false } } : undefined,
};

export const foldMachine = createMachine({
  id: "commandFold",
  schemas: {
    context: types<FoldContext>(),
    events: {
      seen: types<{ readonly done: boolean; readonly at: number }>(),
      elapsed: types<Record<string, never>>(),
      enter: types<Record<string, never>>(),
      leave: types<Record<string, never>>(),
    },
  },
  context: { hovered: false, due: null },
  initial: "unseen",
  states: {
    /** Not yet shown: what it is when first shown decides. */
    unseen: {
      on: {
        ...hover,
        seen: ({ event }) => ({ target: event.done ? "settled" : "running" }),
      },
    },
    running: {
      on: {
        ...hover,
        seen: ({ context, event }) =>
          event.done
            ? { target: "finishing", context: { ...context, due: event.at + COLLAPSE_DELAY_MS } }
            : undefined,
      },
    },
    /** Seen finishing: open until the delay passes. */
    finishing: {
      on: {
        ...hover,
        elapsed: ({ context }) => ({ target: context.hovered ? "held" : "settled" }),
      },
    },
    /** The delay passed under the pointer: open until it leaves. */
    held: {
      on: {
        leave: ({ context }) => ({ target: "settled", context: { ...context, hovered: false } }),
      },
    },
    /** Folds unless the user chose otherwise; nothing moves it again. */
    settled: { type: "final" },
  },
});

export type FoldState = "unseen" | "running" | "finishing" | "held" | "settled";

const folds = createMachineStore(foldMachine);

/** Test teardown: every command's fold forgotten. */
export const clearFolds = () => folds.clear();

/** The fold's state, as its row reads it. */
export const foldOf = (id: string) => {
  const { value, context } = folds.get(id);

  // SAFETY: the fold machine's states are exactly FoldState's members.
  return { state: value, hovered: context.hovered, due: context.due };
};

/** The row is on screen: what it is now. */
export const showFold = (id: string, done: boolean, at: number) => {
  folds.send(id, { type: "seen", done, at });
};

/** The row left the screen: the pointer can't be over it any more. */
export const hideFold = (id: string) => {
  folds.send(id, { type: "leave" });
};

export const enterFold = (id: string) => folds.send(id, { type: "enter" });

export const leaveFold = (id: string) => folds.send(id, { type: "leave" });

/** The deadline reached while the row is on screen. */
export const elapseFold = (id: string) => folds.send(id, { type: "elapsed" });

/** Whether the command's fold delay has passed, and the pointer handlers that hold it open. */
export const useSettled = (id: string, done: boolean) => {
  const snapshot = useSyncExternalStore(folds.subscribe, () => folds.get(id));
  const state = snapshot.value;
  const { due } = snapshot.context;

  // Before paint, so a command done when first shown never draws open for a frame.
  useLayoutEffect(() => {
    showFold(id, done, Date.now());
  }, [id, done]);

  useEffect(() => () => hideFold(id), [id]);

  useEffect(() => {
    if (state !== "finishing" || due === null) return undefined;
    const timer = setTimeout(() => elapseFold(id), Math.max(0, due - Date.now()));

    return () => clearTimeout(timer);
  }, [id, state, due]);

  return {
    settled: state === "settled",
    hover: { onPointerEnter: () => enterFold(id), onPointerLeave: () => leaveFold(id) },
  };
};
