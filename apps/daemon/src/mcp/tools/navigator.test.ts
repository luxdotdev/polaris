import { expect, test } from "bun:test";
import {
  AnswerAction,
  AttemptId,
  ConstellationCommand,
  ConstellationId,
  ConstellationResult,
  LEAD_QUESTION_ATTEMPT_ID,
  MessageTarget,
  SessionId,
  SetConstellationStateAction,
  WorkspaceId,
} from "@polaris/protocol";
import { Effect, Schema } from "effect";
import { McpBinding } from "../binding.ts";
import { LEAD_TOOL_NAMES, fakeCommands } from "../testing.ts";
import { attachNavigatorHooks, constellationTools } from "./index.ts";
import { navigatorQuestionHooks } from "./navigatorQuestions.ts";

const navigatorBinding = McpBinding.cases.Navigator.make({
  sessionId: SessionId.make("navigator"),
  constellationId: ConstellationId.make("c1"),
  workspaceId: WorkspaceId.make("ws"),
});

const NAVIGATOR_TOOLS = [
  "status",
  "message_lead",
  "answer",
  "escalate",
  "message_user",
  "request_handover",
];

const invoke = (
  tools: ReturnType<typeof constellationTools>,
  name: string,
  input: Record<string, typeof Schema.Json.Type>
) => {
  const tool = tools.find((entry) => entry.name === name);

  if (!tool) throw new Error(`No ${name} tool`);

  return tool.call(
    Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json))(JSON.stringify(input))
  );
};

const HOOK_INPUTS = {
  answer: { task: "A1", questionId: "base", text: "Use main" },
  escalate: { task: "A1", questionId: "base" },
  message_user: { kind: "decision", text: "Ship now?", options: [{ label: "Ship" }] },
} as const;

test("the Navigator catalog has its own tools and no graph-editing tool", () => {
  const names = constellationTools(navigatorBinding, fakeCommands().commands).map((t) => t.name);
  const own = names.slice(0, NAVIGATOR_TOOLS.length);

  expect(own).toEqual(NAVIGATOR_TOOLS);

  for (const editing of ["plan", "dispatch", "review", "set_state", "message", "logbook_note"])
    expect(names).not.toContain(editing);
  // The shared session tools follow, as they do for a Lead.
  expect(names.slice(NAVIGATOR_TOOLS.length)).toEqual(
    LEAD_TOOL_NAMES.slice(LEAD_TOOL_NAMES.indexOf("docs")).filter((tool) => tool !== "visualize")
  );
});

test("message_lead submits a Message to the Lead as the bound session", async () => {
  const fake = fakeCommands();
  const tools = constellationTools(navigatorBinding, fake.commands);

  expect((await invoke(tools, "message_lead", { text: "" })).isError).toBe(true);
  expect(
    (await invoke(tools, "message_lead", { text: "Go", authority: "may_decide_and_continue" }))
      .isError
  ).toBe(true);
  expect(fake.calls).toHaveLength(0);

  const result = await invoke(tools, "message_lead", { text: "Keep the old import path" });

  expect(result.isError).not.toBe(true);
  expect(fake.calls.map((c) => [c.binding, c.command])).toEqual([
    [
      { kind: "session", sessionId: navigatorBinding.sessionId },
      ConstellationCommand.cases.Message.make({
        constellationId: navigatorBinding.constellationId,
        target: MessageTarget.cases.Lead.make({}),
        text: "Keep the old import path",
      }),
    ],
  ]);
});

test.each(Object.entries(HOOK_INPUTS))(
  "%s is pending until its hook is attached, and submits nothing",
  async (name, input) => {
    const fake = fakeCommands();
    const result = await invoke(constellationTools(navigatorBinding, fake.commands), name, input);

    expect(result.structuredContent?.findings?.map((f) => f.code)).toEqual(["E-NAVIGATOR-PENDING"]);
    expect(fake.calls).toHaveLength(0);
  }
);

test("an attached hook receives the decoded input and the Navigator's binding", async () => {
  const fake = fakeCommands();
  const seen: Array<unknown> = [];

  attachNavigatorHooks(fake.commands, {
    escalate: (input, context) =>
      Effect.sync(() => {
        seen.push([input, context.binding]);

        return new ConstellationResult({
          summary: "Escalated.",
          next: "Wait for the user.",
          revision: 9,
          sequence: null,
        });
      }),
  });

  const tools = constellationTools(navigatorBinding, fake.commands);
  const escalated = await invoke(tools, "escalate", HOOK_INPUTS.escalate);
  const answered = await invoke(tools, "answer", HOOK_INPUTS.answer);

  expect(escalated.isError).not.toBe(true);
  expect(seen).toEqual([[HOOK_INPUTS.escalate, navigatorBinding]]);
  expect(answered.structuredContent?.findings?.[0]?.code).toBe("E-NAVIGATOR-PENDING");
});

test("answer and escalate name the Task's Attempt and submit as the Navigator", async () => {
  const fake = fakeCommands();
  attachNavigatorHooks(fake.commands, navigatorQuestionHooks);
  const tools = constellationTools(navigatorBinding, fake.commands);
  const attemptId = AttemptId.make("attempt-A1");
  const { constellationId } = navigatorBinding;

  expect((await invoke(tools, "answer", HOOK_INPUTS.answer)).isError).not.toBe(true);
  expect((await invoke(tools, "escalate", HOOK_INPUTS.escalate)).isError).not.toBe(true);
  expect(fake.calls.map((c) => [c.binding, c.command])).toEqual([
    [
      { kind: "session", sessionId: navigatorBinding.sessionId },
      ConstellationCommand.cases.Answer.make({
        constellationId,
        action: AnswerAction.cases.Question.make({
          attemptId,
          questionId: "base",
          text: "Use main",
        }),
      }),
    ],
    [
      { kind: "session", sessionId: navigatorBinding.sessionId },
      ConstellationCommand.cases.Escalate.make({ constellationId, attemptId, questionId: "base" }),
    ],
  ]);
  expect(
    (await invoke(tools, "message_user", HOOK_INPUTS.message_user)).structuredContent?.findings?.[0]
      ?.code
  ).toBe("E-NAVIGATOR-PENDING");
});

test("answer and escalate can name a Lead question without resolving a worker", async () => {
  const fake = fakeCommands();
  attachNavigatorHooks(fake.commands, navigatorQuestionHooks);
  const tools = constellationTools(navigatorBinding, fake.commands);
  const question = { task: "@lead", questionId: "q1" };
  const text = "Ship at noon.";
  const { constellationId } = navigatorBinding;

  expect((await invoke(tools, "answer", { ...question, text })).isError).not.toBe(true);
  expect((await invoke(tools, "escalate", question)).isError).not.toBe(true);
  expect(fake.references).toEqual([]);
  expect(fake.calls.map((c) => c.command)).toEqual([
    ConstellationCommand.cases.Answer.make({
      constellationId,
      action: AnswerAction.cases.Question.make({
        attemptId: LEAD_QUESTION_ATTEMPT_ID,
        questionId: question.questionId,
        text,
      }),
    }),
    ConstellationCommand.cases.Escalate.make({
      constellationId,
      attemptId: LEAD_QUESTION_ATTEMPT_ID,
      questionId: question.questionId,
    }),
  ]);
});

test("request_handover submits the Lead handover as the Navigator, at the Lead's Turn boundary", async () => {
  const fake = fakeCommands();
  const tools = constellationTools(navigatorBinding, fake.commands);

  expect((await invoke(tools, "request_handover", { summary: "" })).isError).toBe(true);

  const result = await invoke(tools, "request_handover", { summary: "The Lead's context is full" });

  expect(result.isError).not.toBe(true);
  expect(fake.calls.map((c) => [c.binding, c.command])).toEqual([
    [
      { kind: "session", sessionId: navigatorBinding.sessionId },
      ConstellationCommand.cases.SetState.make({
        constellationId: navigatorBinding.constellationId,
        action: SetConstellationStateAction.cases.HandOver.make({
          summary: "The Lead's context is full",
          interrupt: false,
        }),
      }),
    ],
  ]);
});
