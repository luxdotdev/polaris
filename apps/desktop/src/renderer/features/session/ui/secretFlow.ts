/**
 * A Secret Request card's flow (11-1) as a pure decider: editing, saving, failed, saved or
 * declined. Its snapshots live outside the card so a reply that lands after an unmount still
 * counts; they hold only the phase and the Host's words, never the typed value.
 */
import { createMachineStore } from "@polaris/view-state";
import { useSyncExternalStore } from "react";
import { createMachine, types } from "xstate";

interface Context {
  /** The save in flight; a reply carries the save it answers. */
  readonly attempt: number;
  /** Why the last save failed, as the user reads it. */
  readonly failure: string | null;
}

const save = ({ event }: { readonly event: { readonly attempt: number } }) => ({
  target: "saving" as const,
  context: { attempt: event.attempt, failure: null },
});

const decline = ({ context }: { readonly context: Context }) => ({
  target: "declined" as const,
  context: { ...context, failure: null },
});

export const secretCardMachine = createMachine({
  id: "secretCard",
  schemas: {
    context: types<Context>(),
    events: {
      /** Save securely, with a value that passed `secretDraft`. */
      save: types<{ readonly attempt: number }>(),
      /** The Host's reply: null once it saved the value, else the words to show. */
      reply: types<{ readonly attempt: number; readonly failure: string | null }>(),
      /** Typing after a failure clears it. */
      edit: types<Record<string, never>>(),
      decline: types<Record<string, never>>(),
    },
  },
  context: { attempt: 0, failure: null },
  initial: "editing",
  states: {
    editing: { on: { save, decline } },
    // Decline waits for the save's reply: one request never gets both answers.
    saving: {
      on: {
        reply: ({ context, event }) => {
          if (event.attempt !== context.attempt) return undefined;

          return event.failure === null
            ? { target: "saved" }
            : { target: "failed", context: { ...context, failure: event.failure } };
        },
      },
    },
    failed: {
      on: {
        save,
        decline,
        edit: ({ context }) => ({ target: "editing", context: { ...context, failure: null } }),
      },
    },
    // Both wait for the Host's settle event, which replaces the card.
    saved: { type: "final" },
    declined: { type: "final" },
  },
});

export type SecretCardSnapshot = ReturnType<typeof secretCardMachine.resolveState>;

const cards = createMachineStore(secretCardMachine);

let attempts = 0;

/** One Secret Request's card, across remounts. */
export const secretCardKey = (request: { readonly sessionId: string; readonly id: string }) =>
  `${request.sessionId}\u0000${request.id}`;

export const secretCard = (key: string): SecretCardSnapshot => cards.get(key);

export const useSecretCard = (key: string): SecretCardSnapshot =>
  useSyncExternalStore(cards.subscribe, () => cards.get(key));

export const editSecret = (key: string) => void cards.send(key, { type: "edit" });

/** Sends the value once per save; a second save or a decline waits for this one's reply. */
export const saveSecret = async (
  key: string,
  value: string,
  provide: (value: string) => Promise<string | null>
) => {
  const attempt = ++attempts;

  if (!cards.send(key, { type: "save", attempt })) return;
  const failure = await provide(value);

  cards.send(key, { type: "reply", attempt, failure });
};

export const declineSecret = (key: string, decline: () => void) => {
  if (cards.send(key, { type: "decline" })) decline();
};

/** The request settled (the settled card shows): its card's record goes. */
export const forgetSecretCard = (key: string) => cards.forget(key);

/** A test's teardown. */
export const clearSecretCards = () => cards.clear();
