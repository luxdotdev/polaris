import { expect, test } from "bun:test";
import { ApprovalDecision } from "@polaris/protocol";
import { elicitationPrompt, elicitationResponse } from "./elicitation.ts";
import type * as P from "./protocol.ts";

const form: P.ElicitationParams = {
  sessionId: "s",
  mode: "form",
  message: "How should I release this?",
  requestedSchema: {
    properties: {
      channel: {
        type: "string",
        title: "Channel",
        description: "Which channel gets the build?",
        oneOf: [
          { const: "beta", title: "Beta", description: "TestFlight only" },
          { const: "prod", title: "Production" },
        ],
      },
      platforms: {
        type: "array",
        title: "Platforms",
        items: { enum: ["ios", "android"] },
      },
      build: { type: "integer", title: "Build number" },
      notify: { type: "boolean", title: "Notify testers", default: false },
      notes: { type: "string" },
    },
  },
};

const answer = (answers: ReadonlyArray<ReadonlyArray<string>>, text = "") =>
  ApprovalDecision.cases.Answer.make({ text, answers });

test("each form field becomes a question: enums and booleans offer choices, arrays take several", () => {
  const prompt = elicitationPrompt(form);

  expect(prompt.kind).toBe("question");
  expect(prompt.title).toBe("How should I release this?");
  expect(
    prompt.questions.map((q) => ({
      header: q.header,
      question: q.question,
      options: q.options.map((o) => o.label),
      multiSelect: q.multiSelect,
    }))
  ).toEqual([
    {
      header: "Channel",
      question: "Which channel gets the build?",
      options: ["Beta", "Production"],
      multiSelect: false,
    },
    {
      header: "Platforms",
      question: "Platforms",
      options: ["ios", "android"],
      multiSelect: true,
    },
    { header: "Build number", question: "Build number", options: [], multiSelect: false },
    {
      header: "Notify testers",
      question: "Notify testers",
      options: ["Yes", "No"],
      multiSelect: false,
    },
    { header: "notes", question: "notes", options: [], multiSelect: false },
  ]);
  expect(prompt.questions[0]?.options[0]?.description).toBe("TestFlight only");
});

test("an answer is accepted as content typed by each field: a label gives its value", () => {
  expect(
    elicitationResponse(
      form,
      answer([["Production"], ["ios", "android"], ["42"], ["No"], ["Ship"]])
    )
  ).toEqual({
    action: "accept",
    content: {
      channel: "prod",
      platforms: ["ios", "android"],
      build: 42,
      notify: false,
      notes: "Ship",
    },
  });
});

test("an answer that doesn't fit a number field leaves it out rather than sending text", () => {
  expect(elicitationResponse(form, answer([["Beta"], ["ios"], ["soon"], ["yes"], ["x"]]))).toEqual({
    action: "accept",
    content: { channel: "beta", platforms: ["ios"], notify: true, notes: "x" },
  });
});

test("one typed answer fills a single-field form; Deny declines; Allow takes defaults and first choices", () => {
  const single: P.ElicitationParams = {
    sessionId: "s",
    mode: "form",
    message: "Which branch?",
    requestedSchema: { properties: { branch: { type: "string" } } },
  };

  expect(elicitationResponse(single, ApprovalDecision.cases.Answer.make({ text: "main" }))).toEqual(
    { action: "accept", content: { branch: "main" } }
  );
  expect(elicitationResponse(form, ApprovalDecision.cases.Deny.make({ reason: null }))).toEqual({
    action: "decline",
  });
  expect(elicitationResponse(form, ApprovalDecision.cases.Allow.make({ remember: false }))).toEqual(
    {
      action: "accept",
      content: { channel: "beta", platforms: ["ios"], notify: false },
    }
  );
});
