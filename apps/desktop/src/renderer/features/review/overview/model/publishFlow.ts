/**
 * "Publish as description" (09-10) as a pure decider: closed, confirming, publishing. A
 * publish can't be cancelled once sent (GitHub takes it either way), so the confirm stays
 * open until it answers, and a refusal shows only in the confirm it belongs to.
 */
import { createMachine, type EventFromLogic, types } from "xstate";

export interface PublishContext {
  /** The last publish's refusal, cleared when the confirm closes or publishes again. */
  readonly error: string | null;
}

const CLOSED = { target: "closed" as const, context: { error: null } };

export const publishMachine = createMachine({
  id: "publish",
  schemas: {
    context: types<PublishContext>(),
    events: {
      open: types<Record<string, never>>(),
      close: types<Record<string, never>>(),
      publish: types<Record<string, never>>(),
      succeed: types<Record<string, never>>(),
      fail: types<{ readonly message: string }>(),
    },
    emitted: {
      /** Send the description now. */
      publish: types<Record<string, never>>(),
    },
  },
  context: { error: null },
  initial: "closed",
  states: {
    closed: { on: { open: () => ({ target: "confirming" as const, context: { error: null } }) } },
    confirming: {
      on: {
        close: () => CLOSED,
        publish: (_, enq) => {
          enq.emit({ type: "publish" });

          return { target: "publishing" as const, context: { error: null } };
        },
      },
    },
    publishing: {
      on: {
        succeed: () => CLOSED,
        fail: ({ event }) => ({
          target: "confirming" as const,
          context: { error: event.message },
        }),
      },
    },
  },
});

export type PublishSnapshot = ReturnType<typeof publishMachine.resolveState>;

export type PublishEvent = EventFromLogic<typeof publishMachine>;
