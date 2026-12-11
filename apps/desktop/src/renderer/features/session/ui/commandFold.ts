/**
 * When a finished command's output may fold (11-7, `model/collapse.ts`): at once for one done
 * when first shown; for one seen finishing, after the delay and once the pointer has left it.
 * Kept per command outside the row, so a row scrolled out and back keeps its place.
 */
import { createMachineStore } from "@polaris/view-state";
import { useEffect, useLayoutEffect, useSyncExternalStore } from "react";
import { createMachine, types } from "xstate";
import { COLLAPSE_DELAY_MS } from "../model/collapse.ts";

export type FoldEvent =
  | { readonly type: "seen"; readonly done: boolean }
  | { readonly type: "elapsed" }
  | { readonly type: "enter" }
  | { readonly type: "leave" };

interface FoldContext {
  readonly hovered: boolean;
}

/** Where the pointer is, kept while the fold still waits on it. */
const hover = {
  enter: ({ context }: { readonly context: FoldContext }) =>
    context.hovered ? undefined : { context: { hovered: true } },
  leave: ({ context }: { readonly context: FoldContext }) =>
    context.hovered ? { context: { hovered: false } } : undefined,
};

export const foldMachine = createMachine({
  id: "commandFold",
  schemas: {
    context: types<FoldContext>(),
    events: {
      seen: types<{ readonly done: boolean }>(),
      elapsed: types<Record<string, never>>(),
      enter: types<Record<string, never>>(),
      leave: types<Record<string, never>>(),
    },
  },
  context: { hovered: false },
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
        seen: ({ event }) => (event.done ? { target: "finishing" } : undefined),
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
    held: { on: { leave: () => ({ target: "settled", context: { hovered: false } }) } },
    /** Folds unless the user chose otherwise; nothing moves it again. */
    settled: { type: "final" },
  },
});

export type FoldState = "unseen" | "running" | "finishing" | "held" | "settled";

const folds = createMachineStore(foldMachine);

/** Test teardown: every command's fold forgotten. */
export const clearFolds = () => folds.clear();

/** Whether the command's fold delay has passed, and the pointer handlers that hold it open. */
export const useSettled = (id: string, done: boolean) => {
  const snapshot = useSyncExternalStore(folds.subscribe, () => folds.get(id));
  const state = snapshot.value;

  // Before paint, so a command done when first shown never draws open for a frame.
  useLayoutEffect(() => {
    folds.send(id, { type: "seen", done });
  }, [id, done]);

  useEffect(() => {
    if (state !== "finishing") return undefined;
    const timer = setTimeout(() => folds.send(id, { type: "elapsed" }), COLLAPSE_DELAY_MS);

    return () => clearTimeout(timer);
  }, [id, state]);

  return {
    settled: state === "settled",
    hover: {
      onPointerEnter: () => folds.send(id, { type: "enter" }),
      onPointerLeave: () => folds.send(id, { type: "leave" }),
    },
  };
};
