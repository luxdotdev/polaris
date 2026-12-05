import {
  ConstellationCommand,
  MessageTarget,
  SetConstellationStateAction,
  type AttemptId,
  type ConstellationRejected,
  type ConstellationResult,
} from "@polaris/protocol";
import { Effect, Schema } from "effect";
import type { McpBinding } from "../binding.ts";
import type { AskUser } from "../sessions/messageUser.ts";
import {
  type BoundTool,
  type ConstellationCommands,
  rejection,
  type toolFactory,
} from "./shared.ts";

export type NavigatorBinding = Extract<McpBinding, { _tag: "Navigator" }>;

type Outcome = Effect.Effect<ConstellationResult, ConstellationRejected>;

export const NavigatorAnswer = Schema.Struct({
  task: Schema.NonEmptyString,
  questionId: Schema.NonEmptyString,
  text: Schema.NonEmptyString,
});

export const NavigatorEscalate = Schema.Struct({
  task: Schema.NonEmptyString,
  questionId: Schema.NonEmptyString,
});

export const NavigatorMessageUser = Schema.Struct({
  kind: Schema.Literals(["update", "decision"]),
  text: Schema.NonEmptyString,
  options: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        label: Schema.NonEmptyString,
        description: Schema.optionalKey(Schema.String),
      })
    )
  ),
});

export const NavigatorHandover = Schema.Struct({ summary: Schema.NonEmptyString });

/** What a hook may use: the bound caller, a command submit, and a Task-to-Attempt resolver. */
export interface NavigatorHookContext {
  readonly binding: NavigatorBinding;
  readonly submit: (command: ConstellationCommand) => Outcome;
  readonly attempt: (task: string) => Effect.Effect<AttemptId, ConstellationRejected>;
}

/**
 * The Navigator tools' effects (ENG-1166): `answer` and `escalate` (D4) and `messageUser` (D5)
 * are pending until attached; `requestHandover` runs the Lead handover unless replaced.
 */
export interface NavigatorHooks {
  readonly answer: (input: typeof NavigatorAnswer.Type, context: NavigatorHookContext) => Outcome;
  readonly escalate: (
    input: typeof NavigatorEscalate.Type,
    context: NavigatorHookContext
  ) => Outcome;
  readonly messageUser: (
    input: typeof NavigatorMessageUser.Type,
    context: NavigatorHookContext
  ) => Outcome;
  readonly requestHandover: (
    input: typeof NavigatorHandover.Type,
    context: NavigatorHookContext
  ) => Outcome;
}

const pending = (tool: string) => () =>
  Effect.fail(
    rejection(
      "E-NAVIGATOR-PENDING",
      `${tool} is not available to the Navigator yet`,
      "Steer the Lead with message_lead, or leave the decision for the user."
    )
  );

/** The Navigator's handover is the Lead's own, at the Lead's next Turn boundary. */
const requestHandover: NavigatorHooks["requestHandover"] = (input, context) =>
  context.submit(
    ConstellationCommand.cases.SetState.make({
      constellationId: context.binding.constellationId,
      action: SetConstellationStateAction.cases.HandOver.make({
        summary: input.summary,
        interrupt: false,
      }),
    })
  );

export const pendingNavigatorHooks: NavigatorHooks = {
  answer: pending("answer"),
  escalate: pending("escalate"),
  messageUser: pending("message_user"),
  requestHandover,
};

const hooksByCommands = new WeakMap<ConstellationCommands, NavigatorHooks>();

/** Wire Navigator effects over these commands; hooks left out stay pending. */
export const attachNavigatorHooks = (
  commands: ConstellationCommands,
  hooks: Partial<NavigatorHooks>
) => {
  hooksByCommands.set(commands, { ...navigatorHooksFor(commands), ...hooks });
};

export const navigatorHooksFor = (commands: ConstellationCommands): NavigatorHooks =>
  hooksByCommands.get(commands) ?? pendingNavigatorHooks;

/** `answer`, `escalate` and `message_user`, loaded on their first call rather than at start. */
export const deferredNavigatorHooks = (
  commands: ConstellationCommands,
  askUser?: AskUser
): Partial<NavigatorHooks> => {
  const questions = Effect.promise(() => import("./navigatorQuestions.ts"));

  const hooks: Partial<NavigatorHooks> = {
    answer: (input, context) =>
      Effect.flatMap(questions, (m) => m.navigatorQuestionHooks.answer(input, context)),
    escalate: (input, context) =>
      Effect.flatMap(questions, (m) => m.navigatorQuestionHooks.escalate(input, context)),
  };

  if (askUser === undefined) return hooks;

  const messages = Effect.promise(() => import("../sessions/messageUser.ts"));

  return {
    ...hooks,
    messageUser: (input, context) =>
      Effect.flatMap(messages, (m) => m.messageUserHook(commands, askUser)(input, context)),
  };
};

const C = ConstellationCommand.cases;

/** The Navigator reads and steers; it never edits the graph, dispatches or reviews (ADR 0124). */
export const navigatorTools = (
  binding: NavigatorBinding,
  define: ReturnType<typeof toolFactory>,
  context: NavigatorHookContext,
  status: BoundTool,
  hooks: NavigatorHooks
): ReadonlyArray<BoundTool> => [
  status,
  define(
    "message_lead",
    "Steer the Lead: it reads this as the Navigator's message, never the user's. Use it to pass on the user's intent, correct course, or ask the Lead about a question it raised in prose. The Lead owns the graph; you never plan, dispatch or review.",
    Schema.Struct({ text: Schema.NonEmptyString }),
    (input) =>
      context.submit(
        C.Message.make({
          constellationId: binding.constellationId,
          target: MessageTarget.cases.Lead.make({}),
          text: input.text,
        })
      ),
    { summary: "Message queued for the Lead.", mutates: true }
  ),
  define(
    "answer",
    "Answer a worker's open question, by its short Task id and questionId, only when the user's instructions already settle it. Escalate anything they don't. Never answer a permission approval: only the user grants approvals.",
    NavigatorAnswer,
    (input) => hooks.answer(input, context),
    { summary: "Answer recorded.", mutates: true }
  ),
  define(
    "escalate",
    "Pass an open question up to the user, by its short Task id and questionId, when the user's instructions don't settle it. It goes to Needs You; you never grant approvals.",
    NavigatorEscalate,
    (input) => hooks.escalate(input, context),
    { summary: "Question escalated to the user.", mutates: true }
  ),
  define(
    "message_user",
    "Reach the user. It is the only way out of a Watch Turn, where everything else you write stays folded away; a Turn the user started may use it too. kind update shows text in the transcript and notifies no one. kind decision puts you in Needs You, notifies the user with text and optional options [{label, description?}] as choices, and waits: the user's answer is this call's result.",
    NavigatorMessageUser,
    (input) => hooks.messageUser(input, context)
  ),
  define(
    "request_handover",
    "Ask for a fresh Lead to take over the Constellation, with a summary of what it should know. The Lead hands over at its next Turn boundary, and the new Lead nests under you.",
    NavigatorHandover,
    (input) => hooks.requestHandover(input, context),
    { summary: "Handover requested.", mutates: true }
  ),
];
