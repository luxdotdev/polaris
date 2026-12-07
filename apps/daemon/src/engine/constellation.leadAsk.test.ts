import { expect, test } from "bun:test";
import {
  AnswerAction,
  ConstellationEvent,
  LEAD_QUESTION_ATTEMPT_ID,
  SessionId,
  TurnId,
} from "@polaris/protocol";
import { Predicate, Schema } from "effect";
import { attentionOf } from "../constellation/attention.ts";
import { pendingInputs } from "../constellation/delivery/messages.ts";
import { questionKey } from "../store/constellation.ts";
import { decideConstellation } from "./constellation.ts";
import {
  apply,
  C,
  CID,
  ctx,
  dispatched,
  draft,
  foldDecision,
  LEAD,
} from "./constellation.testing.ts";

const NAVIGATOR = SessionId.make("navigator");

const as = (sessionId: SessionId) => ({ kind: "session" as const, sessionId });

const plain = dispatched();

const attached = foldDecision(plain, [
  ConstellationEvent.cases.NavigatorAttached.make({
    constellationId: CID,
    revision: plain.graph.revision + 1,
    sessionId: NAVIGATOR,
  }),
]);

const ask = C.LeadAsk.make({
  constellationId: CID,
  text: "Which data format should we use?",
  blocking: true,
});

const attemptId = LEAD_QUESTION_ATTEMPT_ID;

const questionId = "q1";

const answer = C.Answer.make({
  constellationId: CID,
  action: AnswerAction.cases.Question.make({ attemptId, questionId, text: "Use CSV." }),
});

const escalate = C.Escalate.make({ constellationId: CID, attemptId, questionId });

const asking = ctx({ binding: as(LEAD), navigatorState: "idle" });

const navigator = ctx({ binding: as(NAVIGATOR) });

test("the Lead's blocking question stays open and records the asking Turn on the wire", () => {
  const leadTurnId = TurnId.make("lead-turn");
  const record = apply(attached, ask, { ...asking, leadTurnId });
  const { openQuestions, pendingNotifications } = record.graph;

  expect(openQuestions).toMatchObject([
    {
      attemptId,
      question: { id: questionId, to: "user", text: ask.text, blocking: true },
      routedTo: "navigator",
    },
  ]);
  expect(pendingNotifications.at(-1)?.item).toMatchObject({ attemptId, leadTurnId });
  expect(attentionOf(record)).toEqual([]);

  const decided = decideConstellation(attached, ask, { ...asking, leadTurnId });
  const queued = decided.events.find((event) => Predicate.isTagged(event, "NotificationQueued"));

  if (queued === undefined) throw new Error("Expected a queued question");
  expect(Schema.encodeSync(ConstellationEvent)(queued)).toMatchObject({
    notification: { item: { attemptId: "@lead", leadTurnId: "lead-turn" } },
  });
});

test("a plain Lead must ask the user directly instead", () => {
  const decision = decideConstellation(plain, ask, asking);

  expect(decision.events).toEqual([]);
  expect(decision.rejection?.findings).toMatchObject([
    {
      code: "E-NO-NAVIGATOR",
      fix: "Ask the user directly in your Turn when you have no Navigator.",
    },
  ]);
});

test.each([ctx(), navigator, ctx({ binding: as(draft().sessionId) })])(
  "an attached Navigator does not grant other callers the Lead's ask (%#)",
  (context) => {
    const decision = decideConstellation(attached, ask, context);

    expect(decision.rejection?.findings.map((f) => f.code)).toEqual(["E-AUTHORITY"]);
    expect(decision.events).toEqual([]);
  }
);

test("the Navigator's answer goes only to the Lead and closes the durable question", () => {
  const record = apply(attached, ask, asking);
  const answered = apply(record, answer, navigator);

  expect(answered.graph.openQuestions).toEqual([]);
  expect(answered.questions.get(questionKey(attemptId, questionId))?.answer).toBe("Use CSV.");
  const inputs = pendingInputs(answered);

  expect(inputs.map((input) => input.sessionId)).toEqual([LEAD]);
  expect(inputs[0]?.text).toContain("Use CSV.");
  expect(
    answered.graph.pendingNotifications.some(({ item }) =>
      Predicate.isTagged(item, "QuestionAnswered")
    )
  ).toBe(false);
  expect(decideConstellation(answered, answer, ctx()).rejection?.findings[0]?.code).toBe(
    "E-QUESTION"
  );
  expect(apply(answered, ask, asking).graph.openQuestions.map((q) => q.question.id)).toEqual([
    "q2",
  ]);
});

test("the Navigator can escalate a Lead question; then only the user may answer", () => {
  const record = apply(attached, ask, asking);
  const escalated = apply(record, escalate, navigator);

  expect(attentionOf(escalated)).toMatchObject([{ sessionId: LEAD, body: ask.text }]);
  expect(decideConstellation(escalated, answer, navigator).rejection?.findings[0]?.code).toBe(
    "E-AUTHORITY"
  );
  expect(apply(escalated, answer, ctx()).graph.openQuestions).toEqual([]);
});

test("an away Navigator leaves a Lead question waiting directly on the user", () => {
  const record = apply(attached, ask, { ...asking, navigatorState: "dormant" });

  expect(record.graph.openQuestions).toMatchObject([{ attemptId, routedTo: "user" }]);
  expect(record.graph.pendingNotifications.at(-1)?.item).not.toHaveProperty("leadTurnId");
  expect(attentionOf(record)).toMatchObject([{ sessionId: LEAD, body: ask.text }]);
});
