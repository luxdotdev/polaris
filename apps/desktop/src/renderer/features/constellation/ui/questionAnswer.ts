/**
 * Explicit view state (ADR 0145) for answering a question to the user (02-8): one machine per
 * question, kept outside any component, so a send can't be cancelled half-way, a refusal keeps
 * the text, and an answer the Daemon took can't be sent again while its event is on the way.
 */
import { createMachineStore, type MachineStore } from "@polaris/view-state";
import { Option } from "effect";
import { useSyncExternalStore } from "react";
import { createMachine, types } from "xstate";

export const QUESTION_ANSWER_STATES = ["asked", "answering", "sending", "sent"] as const;

export interface QuestionAnswerContext {
  /** What the user typed; kept through a refused send. */
  readonly text: string;
  /** The send in flight; a reply counts only for its own token. */
  readonly token: number;
}

export type QuestionAnswerEvent =
  | { readonly type: "open" }
  | { readonly type: "type"; readonly text: string }
  | { readonly type: "cancel" }
  | { readonly type: "submit"; readonly token: number }
  | { readonly type: "succeed"; readonly token: number }
  | { readonly type: "fail"; readonly token: number };

export const questionAnswerMachine = createMachine({
  id: "questionAnswer",
  schemas: {
    context: types<QuestionAnswerContext>(),
    events: {
      open: types<Record<string, never>>(),
      type: types<{ readonly text: string }>(),
      cancel: types<Record<string, never>>(),
      submit: types<{ readonly token: number }>(),
      succeed: types<{ readonly token: number }>(),
      fail: types<{ readonly token: number }>(),
    },
  },
  context: { text: "", token: 0 },
  initial: "asked",
  states: {
    asked: { on: { open: { target: "answering" } } },
    answering: {
      on: {
        type: ({ context, event }) => ({ context: { ...context, text: event.text } }),
        cancel: () => ({ target: "asked" as const, context: { text: "", token: 0 } }),
        submit: ({ context, event }) =>
          context.text.trim() === ""
            ? undefined
            : { target: "sending" as const, context: { ...context, token: event.token } },
      },
    },
    sending: {
      on: {
        succeed: ({ context, event }) =>
          event.token === context.token ? { target: "sent" as const } : undefined,
        fail: ({ context, event }) =>
          event.token === context.token ? { target: "answering" as const } : undefined,
      },
    },
    sent: { type: "final" },
  },
});

export type QuestionAnswerSnapshot = ReturnType<typeof questionAnswerMachine.resolveState>;

export interface QuestionAnswerStore extends Pick<
  MachineStore<QuestionAnswerSnapshot, QuestionAnswerEvent>,
  "get" | "subscribe" | "forget" | "forgetWhere" | "clear"
> {
  readonly open: (key: string) => boolean;
  readonly type: (key: string, text: string) => boolean;
  readonly cancel: (key: string) => boolean;
  /**
   * Sends the typed text with `task`. `None` when a send is in flight, the text is blank, the
   * answer was already sent, or the question was forgotten before the reply.
   */
  readonly submit: (
    key: string,
    task: (text: string) => Promise<boolean>
  ) => Promise<Option.Option<boolean>>;
}

/** The task's answer; a throw, before or after its Promise, is a refusal, never a stuck send. */
const settle = async (task: () => Promise<boolean>) => {
  try {
    return await task();
  } catch {
    return false;
  }
};

export const createQuestionAnswerStore = (): QuestionAnswerStore => {
  const store = createMachineStore(questionAnswerMachine);
  let tokens = 0;

  const submit = async (key: string, task: (text: string) => Promise<boolean>) => {
    const token = ++tokens;

    if (!store.send(key, { type: "submit", token })) return Option.none();
    const sent = await settle(() => task(store.get(key).context.text.trim()));
    const kept = store.send(key, { type: sent ? "succeed" : "fail", token });

    return kept ? Option.some(sent) : Option.none();
  };

  const { get, subscribe, forget, forgetWhere, clear } = store;

  return {
    get,
    subscribe,
    forget,
    forgetWhere,
    clear,
    submit,
    open: (key) => store.send(key, { type: "open" }),
    type: (key, text) => store.send(key, { type: "type", text }),
    cancel: (key) => store.send(key, { type: "cancel" }),
  };
};

export const questionAnswers = createQuestionAnswerStore();

/** One question's key: the same in the Lead chat and in Mission Control's Task preview. */
export const questionKey = (
  hostKey: string,
  constellationId: string,
  attemptId: string,
  questionId: string
) => `${hostKey}\u0000${constellationId}\u0000${attemptId}\u0000${questionId}`;

/** The questions of `constellationId` that are no longer open: their answers go with them. */
export const forgetClosedQuestions = (
  hostKey: string,
  constellationId: string,
  open: ReadonlySet<string>
) =>
  questionAnswers.forgetWhere(
    (key) => key.startsWith(`${hostKey}\u0000${constellationId}\u0000`) && !open.has(key)
  );

export const useQuestionAnswer = (key: string): QuestionAnswerSnapshot =>
  useSyncExternalStore(questionAnswers.subscribe, () => questionAnswers.get(key));
