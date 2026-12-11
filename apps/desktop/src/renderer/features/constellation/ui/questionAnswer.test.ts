import { walkMachine } from "@polaris/view-state/testing";
import { describe, expect, test } from "bun:test";
import { isUnhandled, transition } from "xstate";
import { Option } from "effect";
import {
  createQuestionAnswerStore,
  QUESTION_ANSWER_STATES,
  type QuestionAnswerEvent,
  questionAnswerMachine,
  type QuestionAnswerSnapshot,
} from "./questionAnswer.ts";

/** Two tokens and two texts (one blank) so stale replies and blank sends are tried everywhere. */
const EVENTS: ReadonlyArray<QuestionAnswerEvent> = [
  { type: "open" },
  { type: "type", text: "Yes" },
  { type: "type", text: "  " },
  { type: "cancel" },
  { type: "submit", token: 1 },
  { type: "submit", token: 2 },
  { type: "succeed", token: 1 },
  { type: "succeed", token: 2 },
  { type: "fail", token: 1 },
  { type: "fail", token: 2 },
];

const walk = walkMachine(questionAnswerMachine, { events: EVENTS });

const step = (state: QuestionAnswerSnapshot, event: QuestionAnswerEvent) => {
  const result = transition(questionAnswerMachine, state, event);

  return isUnhandled(state, result) ? null : result[0];
};

describe("questionAnswerMachine graph walk (02-8)", () => {
  test("reaches asked, answering, sending and sent", () => {
    expect(new Set(walk.states.map((s) => s.value))).toEqual(new Set(QUESTION_ANSWER_STATES));
  });

  test("while sending, only its own reply moves it: Cancel, Escape and typing do nothing", () => {
    for (const state of walk.states.filter((s) => s.value === "sending")) {
      for (const event of EVENTS) {
        const next = step(state, event);

        const own =
          (event.type === "succeed" || event.type === "fail") &&
          event.token === state.context.token;

        expect(next !== null && next !== state ? next.context.text : null).toEqual(
          own ? state.context.text : null
        );
      }
    }
  });

  test("a refusal goes back to the field with the text it sent", () => {
    for (const edge of walk.edges.filter(
      (e) => e.state.value === "sending" && e.event.type === "fail"
    ))
      if (edge.nextState.value !== "sending")
        expect([edge.nextState.value, edge.nextState.context.text]).toEqual([
          "answering",
          edge.state.context.text,
        ]);
  });

  test("once sent, nothing opens a second answer", () => {
    for (const state of walk.states.filter((s) => s.value === "sent"))
      for (const event of EVENTS) expect(step(state, event)).toBeNull();
  });

  test("a blank answer is never sent", () => {
    for (const edge of walk.edges)
      if (edge.nextState.value === "sending" && edge.state.value !== "sending")
        expect(edge.state.context.text.trim()).not.toBe("");
  });
});

describe("a send whose task breaks (02-8)", () => {
  test.each([
    [
      "throws before its Promise",
      () => {
        throw new Error("bridge gone");
      },
    ],
    ["rejects", () => Promise.reject(new Error("refused"))],
  ] as const)("one that %s is a refusal: back to answering with the text", async (_, task) => {
    const store = createQuestionAnswerStore();

    store.open("q");
    store.type("q", "Yes");
    const result = await store.submit("q", task);

    expect([result, store.get("q").value, store.get("q").context.text]).toEqual([
      Option.some(false),
      "answering",
      "Yes",
    ]);
  });
});
