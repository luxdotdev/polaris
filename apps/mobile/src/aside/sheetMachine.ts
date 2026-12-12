/**
 * Whether the Aside sheet is open, and whether it shows the cleared Asides (17-3), as an XState
 * statechart used as a pure decider. The controller holds the snapshot, so it starts closed with
 * each session's controller and never carries another session's latch.
 */
import { createMachine, type EventFromLogic, types } from "xstate";

export interface SheetContext {
  /** Earlier is open: the cleared Asides show above the open one. */
  readonly earlier: boolean;
}

const HANDLED = {};

const closed = { earlier: false };

export const sheetMachine = createMachine({
  id: "asideSheet",
  schemas: {
    context: types<SheetContext>(),
    events: {
      /** The header's pill, or `/btw` in the thread composer. */
      open: types<Record<string, never>>(),
      close: types<Record<string, never>>(),
      /** Earlier · n, or Hide earlier. */
      earlier: types<Record<string, never>>(),
      /** Clear went through: the Aside just cleared joins Earlier, which folds away. */
      cleared: types<Record<string, never>>(),
    },
  },
  context: closed,
  initial: "closed",
  states: {
    closed: {
      on: { open: () => ({ target: "open", context: closed }), close: HANDLED, cleared: HANDLED },
    },
    open: {
      on: {
        open: HANDLED,
        close: () => ({ target: "closed", context: closed }),
        earlier: ({ context }) => ({ context: { earlier: !context.earlier } }),
        cleared: () => ({ context: closed }),
      },
    },
  },
});

export type SheetSnapshot = ReturnType<typeof sheetMachine.resolveState>;

export type SheetEvent = EventFromLogic<typeof sheetMachine>;
