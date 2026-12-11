/**
 * A destructive row's confirm in place (21-2, ADR 0145) as an XState pure decider: resting or
 * asking. A disabled reason that arrives while it asks closes the confirm, so a row that says it
 * is disabled never offers the confirming button, and it never reopens by itself.
 */
import { createMachine, initialTransition, transition, types } from "xstate";

export interface ConfirmContext {
  /** The row has a disabled reason now. */
  readonly disabled: boolean;
  /** The last step out of asking was Cancel or esc: focus goes back to the action. */
  readonly returnFocus: boolean;
}

export type ConfirmEvent =
  | { readonly type: "ask" }
  | { readonly type: "cancel" }
  | { readonly type: "confirm" }
  | { readonly type: "reason"; readonly disabled: boolean };

export const confirmMachine = createMachine({
  id: "settingsConfirm",
  schemas: {
    context: types<ConfirmContext>(),
    events: {
      ask: types<Record<string, never>>(),
      cancel: types<Record<string, never>>(),
      confirm: types<Record<string, never>>(),
      reason: types<{ readonly disabled: boolean }>(),
    },
    emitted: { confirmed: types<Record<string, never>>() },
  },
  context: { disabled: false, returnFocus: false },
  initial: "resting",
  states: {
    resting: {
      on: {
        ask: ({ context }) =>
          context.disabled
            ? undefined
            : { target: "asking" as const, context: { ...context, returnFocus: false } },
        reason: ({ context, event }) => ({ context: { ...context, disabled: event.disabled } }),
      },
    },
    asking: {
      on: {
        cancel: ({ context }) => ({
          target: "resting" as const,
          context: { ...context, returnFocus: true },
        }),
        confirm: ({ context }, enq) => {
          enq.emit({ type: "confirmed" });

          return { target: "resting" as const, context: { ...context, returnFocus: false } };
        },
        reason: ({ event }) =>
          event.disabled
            ? { target: "resting" as const, context: { disabled: true, returnFocus: false } }
            : undefined,
      },
    },
  },
});

export type ConfirmSnapshot = ReturnType<typeof confirmMachine.resolveState>;

export const CONFIRM_START: ConfirmSnapshot = initialTransition(confirmMachine)[0];

/** One step of the confirm: the snapshot after it, and whether the row's action runs. */
export interface ConfirmStep {
  readonly snapshot: ConfirmSnapshot;
  /** The step emitted `confirmed`. */
  readonly confirmed: boolean;
}

export const confirmStep = (before: ConfirmSnapshot, event: ConfirmEvent): ConfirmStep => {
  const [snapshot, actions] = transition(confirmMachine, before, event);

  // SAFETY: XState's executable actions carry `kind`; an emit carries its emitted event.
  const emits = actions as ReadonlyArray<{
    readonly kind?: string;
    readonly event?: { readonly type?: string };
  }>;

  return {
    snapshot,
    confirmed: emits.some((a) => a.kind === "emit" && a.event?.type === "confirmed"),
  };
};

/** The snapshot that agrees with the row's disabled reason now; `before` when it already does. */
export const confirmSynced = (before: ConfirmSnapshot, disabled: boolean): ConfirmSnapshot =>
  before.context.disabled === disabled
    ? before
    : confirmStep(before, { type: "reason", disabled }).snapshot;
