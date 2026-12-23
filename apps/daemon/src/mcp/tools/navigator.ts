import {
  ConstellationCommand,
  MessageTarget,
  SetConstellationStateAction,
  type AttemptId,
  type ConstellationRejected,
  type ConstellationResult,
} from "@polaris/protocol";
import { Effect, Schema } from "effect";
import { AgentMessageText } from "../../constellation/agentText.ts";
import { hasProseChoices } from "../../constellation/navigator/proseQuestion.ts";
import type { McpBinding } from "../binding.ts";
import {
  type BoundTool,
  type ConstellationCommands,
  rejection,
  type toolFactory,
} from "./shared.ts";

export type NavigatorBinding = Extract<McpBinding, { _tag: "Navigator" }>;

type Outcome = Effect.Effect<ConstellationResult, ConstellationRejected>;

const QuestionSource = Schema.NonEmptyString.annotate({
  description: "The worker's short Task id, or @lead for the Lead's question.",
});

export const NavigatorAnswer = Schema.Struct({
  task: QuestionSource,
  questionId: Schema.NonEmptyString,
  text: Schema.NonEmptyString,
});

export const NavigatorEscalate = Schema.Struct({
  task: QuestionSource,
  questionId: Schema.NonEmptyString,
});

export const NavigatorMessageUser = Schema.Struct({
  kind: Schema.Literals(["update", "decision"]).annotate({
    description: "update shows text and notifies no one; decision asks and waits for the answer.",
  }),
  text: Schema.NonEmptyString.annotate({ description: "What the user reads." }),
  options: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        label: Schema.NonEmptyString.annotate({ description: "The choice as the user picks it." }),
        description: Schema.optionalKey(
          Schema.String.annotate({ description: "A line under the label." })
        ),
      })
    ).annotate({ description: "With decision: the choices offered." })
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
    Schema.Struct({ text: AgentMessageText.annotate({ description: "Up to 32,000 characters." }) }),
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
    "Answer an open question from a worker or the Lead only when the user's instructions already settle it. Escalate anything they don't. Never answer a permission approval: only the user grants approvals.",
    NavigatorAnswer,
    (input) => hooks.answer(input, context),
    { summary: "Answer recorded.", mutates: true }
  ),
  define(
    "escalate",
    "Pass an open question from a worker or the Lead up to the user when the user's instructions don't settle it. It goes to Needs You; you never grant approvals.",
    NavigatorEscalate,
    (input) => hooks.escalate(input, context),
    { summary: "Question escalated to the user.", mutates: true }
  ),
  define(
    "message_user",
    "Speak to the user; your plain Turn text stays folded, even when the user started the Turn. Use kind update for a quiet transcript update. Use kind decision to put a question in Needs You and wait for the user's answer. Put choices in options [{label, description?}], never lettered or numbered in text. Use escalate for an existing question from the Lead or a worker.",
    NavigatorMessageUser,
    (input) =>
      hasProseChoices(input.text)
        ? Effect.fail(
            rejection(
              "E-PROSE-CHOICES",
              "Choices in message text were not sent",
              "Re-ask with message_user (kind decision). Put the question in text and each choice in options."
            )
          )
        : hooks.messageUser(input, context),
    { mutates: true, revision: false }
  ),
  define(
    "request_handover",
    "Ask for a fresh Lead to take over the Constellation, with a summary of what it should know. The Lead hands over at its next Turn boundary, and the new Lead nests under you.",
    NavigatorHandover,
    (input) => hooks.requestHandover(input, context),
    { summary: "Handover requested.", mutates: true }
  ),
];
