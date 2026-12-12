/**
 * The Needs You hover card's open state (07-4, ADR 0145) as an XState machine used as a pure
 * decider: closed, open, closing (the grace before it closes), and suppressed after a press
 * until the pointer leaves. Every way back to closed forgets the pointer over the card.
 */
import { createMachineStore } from "@polaris/view-state";
import { createMachine, types } from "xstate";

export interface HoverContext {
  /** The pointer rests on the trigger. */
  readonly over: boolean;
  /** The trigger has keyboard focus (`:focus-visible`). */
  readonly keyboard: boolean;
  /** The pointer rests on the card. */
  readonly onCard: boolean;
}

export type HoverEvent =
  | { readonly type: "enter" }
  | { readonly type: "leave" }
  | { readonly type: "press" }
  | { readonly type: "focus"; readonly visible: boolean }
  | { readonly type: "blur" }
  | { readonly type: "cardEnter" }
  | { readonly type: "cardLeave" }
  /** Radix asks to open (after its delay) or to close. */
  | { readonly type: "want"; readonly open: boolean }
  /** The grace after leaving ran out. */
  | { readonly type: "elapsed" }
  /** Nothing waits any more, or a modal opened: the card goes and remembers nothing. */
  | { readonly type: "gone" };

const REST: HoverContext = { over: false, keyboard: false, onCard: false };

type Args = { readonly context: HoverContext };

const closed = ({ context }: Args) => ({
  target: "closed" as const,
  context: { ...context, onCard: false },
});

/** Leaving the trigger or the card closes after the grace, unless the pointer is on the other. */
const away = (context: HoverContext) =>
  context.onCard || context.over || context.keyboard
    ? { context }
    : { target: "closing" as const, context };

const open = {
  enter: ({ context }: Args) => ({ target: "open" as const, context: { ...context, over: true } }),
  leave: ({ context }: Args) => away({ ...context, over: false }),
  press: ({ context }: Args) => ({
    target: "suppressed" as const,
    context: { ...context, over: true, onCard: false },
  }),
  blur: ({ context }: Args) => away({ ...context, keyboard: false }),
  // Focus that isn't the keyboard's lets go of the keyboard hold, like a blur.
  focus: ({ context, event }: Args & { readonly event: { readonly visible: boolean } }) =>
    event.visible
      ? { target: "open" as const, context: { ...context, keyboard: true } }
      : away({ ...context, keyboard: false }),
  cardEnter: ({ context }: Args) => ({
    target: "open" as const,
    context: { ...context, onCard: true },
  }),
  cardLeave: ({ context }: Args) => away({ ...context, onCard: false }),
  want: ({ context, event }: Args & { readonly event: { readonly open: boolean } }) =>
    event.open ? undefined : closed({ context }),
};

export const hoverMachine = createMachine({
  id: "needsYouHover",
  schemas: {
    context: types<HoverContext>(),
    events: {
      enter: types<Record<string, never>>(),
      leave: types<Record<string, never>>(),
      press: types<Record<string, never>>(),
      focus: types<{ readonly visible: boolean }>(),
      blur: types<Record<string, never>>(),
      cardEnter: types<Record<string, never>>(),
      cardLeave: types<Record<string, never>>(),
      want: types<{ readonly open: boolean }>(),
      elapsed: types<Record<string, never>>(),
      gone: types<Record<string, never>>(),
    },
  },
  context: REST,
  initial: "closed",
  on: {
    gone: () => ({ target: ".closed" as const, context: REST }),
    focus: ({ context, event }) => ({ context: { ...context, keyboard: event.visible } }),
  },
  states: {
    closed: {
      on: {
        enter: ({ context }) => ({ context: { ...context, over: true } }),
        leave: ({ context }) => ({ context: { ...context, over: false } }),
        press: ({ context }) => ({ target: "suppressed", context: { ...context, over: true } }),
        blur: ({ context }) => ({ context: { ...context, keyboard: false } }),
        // Only the pointer on the trigger or keyboard focus invites the card.
        want: ({ context, event }) =>
          event.open && (context.over || context.keyboard) ? { target: "open" } : undefined,
      },
    },
    open: { on: open },
    closing: {
      on: {
        ...open,
        elapsed: closed,
      },
    },
    // A press selects the row: neither its focus nor Radix's late open shows the card again.
    suppressed: {
      on: {
        leave: ({ context }) => ({
          target: "closed",
          context: { ...context, over: false, keyboard: false },
        }),
        blur: ({ context }) => ({ context: { ...context, keyboard: false } }),
      },
    },
  },
});

export type HoverSnapshot = ReturnType<typeof hoverMachine.resolveState>;

/** Whether the card shows: open or in its grace, while something waits and no modal is up. */
export const hoverShown = (snapshot: HoverSnapshot, waiting: boolean, modal: boolean) =>
  waiting && !modal && (snapshot.value === "open" || snapshot.value === "closing");

/** One snapshot per mounted trigger (`useId`), kept outside the component. */
export const hovers = createMachineStore(hoverMachine);
