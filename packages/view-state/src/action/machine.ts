/**
 * One user action on one record (send, rename, cancel) as an XState statechart used as a pure
 * decider: idle, pending, done, failed. A second `submit` while pending is ignored, and a reply
 * counts only for the attempt it answers.
 */
import { Option } from "effect";
import { createMachine, types } from "xstate";

export interface ActionContext<A, E> {
  /** The submit's attempt, unique in its store; a reply carries the attempt it answers. */
  readonly attempt: number;
  /** The last answer: set by `done`, kept through a resubmit and a failure, cleared by `reset`. */
  readonly value: Option.Option<A>;
  /** Set only in `failed`. */
  readonly error: Option.Option<E>;
}

export type ActionEvent<A, E> =
  | { readonly type: "submit"; readonly attempt: number }
  | { readonly type: "succeed"; readonly attempt: number; readonly value: A }
  | { readonly type: "fail"; readonly attempt: number; readonly error: E }
  /** Back to idle from done or failed (a dismissed error, a cleared result); not from pending. */
  | { readonly type: "reset" };

export const ACTION_STATES = ["idle", "pending", "done", "failed"] as const;

export type ActionState = (typeof ACTION_STATES)[number];

const cleared = (attempt: number) => ({
  attempt,
  value: Option.none(),
  error: Option.none(),
});

/** The action machine for a value `A` and an error `E`; build it once per kind of action. */
export const actionMachine = <A, E>() => {
  const submit = ({
    context,
    event,
  }: {
    readonly context: ActionContext<A, E>;
    readonly event: { readonly attempt: number };
  }) => ({
    target: "pending" as const,
    context: { attempt: event.attempt, value: context.value, error: Option.none<E>() },
  });

  const reset = ({ context }: { readonly context: ActionContext<A, E> }) => ({
    target: "idle" as const,
    context: cleared(context.attempt),
  });

  return createMachine({
    id: "action",
    schemas: {
      context: types<ActionContext<A, E>>(),
      events: {
        submit: types<{ readonly attempt: number }>(),
        succeed: types<{ readonly attempt: number; readonly value: A }>(),
        fail: types<{ readonly attempt: number; readonly error: E }>(),
        reset: types<Record<string, never>>(),
      },
    },
    context: cleared(0),
    initial: "idle",
    states: {
      idle: { on: { submit } },
      pending: {
        on: {
          succeed: ({ context, event }) =>
            event.attempt !== context.attempt
              ? undefined
              : { target: "done", context: { ...context, value: Option.some(event.value) } },
          fail: ({ context, event }) =>
            event.attempt !== context.attempt
              ? undefined
              : { target: "failed", context: { ...context, error: Option.some(event.error) } },
        },
      },
      done: { on: { submit, reset } },
      failed: { on: { submit, reset } },
    },
  });
};

export type ActionMachine<A, E> = ReturnType<typeof actionMachine<A, E>>;

export type ActionSnapshot<A, E> = ReturnType<ActionMachine<A, E>["resolveState"]>;
