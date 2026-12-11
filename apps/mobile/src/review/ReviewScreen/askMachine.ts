/**
 * One question to the reviewer (19-5): sending, sent and waiting on the reviewer's session, then
 * answered or failed for good, so an answer once read never goes back to "Reading…".
 */
import { createMachine, type EventFromLogic, types } from "xstate";

export interface AskContext {
  readonly question: string;
  readonly findingId: string;
  /** The reviewer's session and the Turn that answers; set once the Host took the question. */
  readonly sessionId: string | null;
  readonly turnId: string | null;
  /** The answer, or why there is none; set in `answered` and `failed`. */
  readonly text: string | null;
}

export const askEvents = {
  ask: types<{ readonly question: string; readonly findingId: string }>(),
  sent: types<{ readonly sessionId: string; readonly turnId: string }>(),
  refused: types<{ readonly message: string }>(),
  answered: types<{ readonly text: string }>(),
  /** The reviewer's Turn ended without an answer. */
  broke: types<{ readonly text: string }>(),
};

const settled =
  (target: "answered" | "failed") =>
  ({
    context,
    event,
  }: {
    readonly context: AskContext;
    readonly event: { readonly text: string };
  }) => ({
    target,
    context: { ...context, text: event.text },
  });

export const askMachine = createMachine({
  id: "ask",
  schemas: { context: types<AskContext>(), events: askEvents },
  context: { question: "", findingId: "", sessionId: null, turnId: null, text: null },
  initial: "idle",
  states: {
    idle: {
      on: {
        ask: ({ event }) => ({
          target: "sending",
          context: {
            question: event.question,
            findingId: event.findingId,
            sessionId: null,
            turnId: null,
            text: null,
          },
        }),
      },
    },
    sending: {
      on: {
        sent: ({ context, event }) => ({
          target: "sent",
          context: { ...context, sessionId: event.sessionId, turnId: event.turnId },
        }),
        refused: ({ context, event }) => ({
          target: "failed",
          context: { ...context, text: event.message },
        }),
      },
    },
    sent: { on: { answered: settled("answered"), broke: settled("failed") } },
    answered: { type: "final" },
    failed: { type: "final" },
  },
});

export type AskSnapshot = ReturnType<typeof askMachine.resolveState>;

export type AskEvent = EventFromLogic<typeof askMachine>;

/** The question's state: idle, sending, sent, answered or failed. */
export const statusOf = (snapshot: AskSnapshot) => snapshot.value;
