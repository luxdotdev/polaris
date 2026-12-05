import { describe, expect, test } from "bun:test";
import {
  AnswerAction,
  type ConstellationCommand,
  ConstellationEvent,
  ConstellationQuestion,
  MessageTarget,
  SessionId,
} from "@polaris/protocol";
import { Predicate } from "effect";
import { decideConstellation } from "../../engine/constellation.ts";
import type { ConstellationBinding } from "../../engine/constellation.inputs.ts";
import {
  apply,
  C,
  CID,
  LEAD,
  ctx,
  dispatched,
  draft,
  foldDecision,
} from "../../engine/constellation.testing.ts";
import type { ConstellationRecord } from "../../store/constellation.ts";
import { watchPrompt } from "../delivery/watch.ts";

const NAV = SessionId.make("navigator");

const WORKER = draft().sessionId;

const ATTEMPT = draft().id;

const as = (sessionId: SessionId): ConstellationBinding => ({ kind: "session", sessionId });

const user: ConstellationBinding = { kind: "user" };

const fold = (record: ConstellationRecord, tag: "NavigatorAttached" | "NavigatorReleased") =>
  foldDecision(record, [
    tag === "NavigatorAttached"
      ? ConstellationEvent.cases.NavigatorAttached.make({
          constellationId: CID,
          revision: record.graph.revision + 1,
          sessionId: NAV,
        })
      : ConstellationEvent.cases.NavigatorReleased.make({
          constellationId: CID,
          revision: record.graph.revision + 1,
          sessionId: NAV,
          reason: "completed",
        }),
  ]);

const ask = (record: ConstellationRecord, to: "user" | "lead", id = "base") =>
  apply(
    record,
    C.WorkerAsk.make({
      constellationId: CID,
      attemptId: ATTEMPT,
      question: new ConstellationQuestion({ id, to, text: "Which base?", blocking: true }),
    }),
    ctx({ binding: as(WORKER) })
  );

const answer = (id = "base") =>
  C.Answer.make({
    constellationId: CID,
    action: AnswerAction.cases.Question.make({
      attemptId: ATTEMPT,
      questionId: id,
      text: "main",
    }),
  });

const escalate = (id = "base") =>
  C.Escalate.make({ constellationId: CID, attemptId: ATTEMPT, questionId: id });

const decide = (
  record: ConstellationRecord,
  binding: ConstellationBinding,
  command: ConstellationCommand
) => decideConstellation(record, command, ctx({ binding }));

/** The refusal codes, or the committed answer's sender when it was admitted. */
const outcome = (
  record: ConstellationRecord,
  binding: ConstellationBinding,
  command: ConstellationCommand
) => {
  const decision = decide(record, binding, command);

  if (decision.rejection !== null) return decision.rejection.findings.map((f) => f.code);

  return decision.events.flatMap((e) =>
    Predicate.isTagged(e, "OperatorMessageSent") || Predicate.isTagged(e, "QuestionEscalated")
      ? [Predicate.isTagged(e, "OperatorMessageSent") ? `answered by ${e.by}` : "escalated"]
      : []
  );
};

const attached = fold(dispatched(), "NavigatorAttached");

const toUser = ask(attached, "user");

const escalated = apply(toUser, escalate(), ctx({ binding: as(NAV) }));

const toLead = ask(attached, "lead");

const DENIED = ["E-AUTHORITY"];

describe("who may answer a question under a Navigator (ADR 0124)", () => {
  test.each([
    ["the user", user, toUser, ["answered by user"]],
    ["the Navigator", as(NAV), toUser, ["answered by navigator"]],
    ["the Lead", as(LEAD), toUser, DENIED],
    ["the worker that asked", as(WORKER), toUser, DENIED],
    ["the user, once escalated", user, escalated, ["answered by user"]],
    ["the Navigator, once it escalated", as(NAV), escalated, DENIED],
    ["the Lead, once escalated", as(LEAD), escalated, DENIED],
    ["the worker, once escalated", as(WORKER), escalated, DENIED],
    ["a released Navigator", as(NAV), fold(toUser, "NavigatorReleased"), DENIED],
    ["a session of no Navigator", as(NAV), ask(dispatched(), "user"), DENIED],
  ] as const)("a question to the user, %s: %#", (_, binding, record, expected) => {
    expect(outcome(record, binding, answer())).toEqual([...expected]);
  });

  test.each([
    ["the Lead", as(LEAD), ["answered by lead"]],
    ["the user", user, ["answered by user"]],
    ["the Navigator", as(NAV), DENIED],
  ] as const)("a question to the Lead, %s", (_, binding, expected) => {
    expect(outcome(toLead, binding, answer())).toEqual([...expected]);
  });

  test("the Navigator's answer closes the question and tells the Lead", () => {
    const answered = apply(toUser, answer(), ctx({ binding: as(NAV) }));

    expect(answered.graph.openQuestions).toEqual([]);
    expect(answered.graph.pendingNotifications.map((n) => n.item._tag)).toContain(
      "QuestionAnswered"
    );
    expect(outcome(answered, user, answer())).toEqual(["E-QUESTION"]);
  });

  test("the Navigator never answers a proposal", () => {
    const proposal = C.Answer.make({
      constellationId: CID,
      action: AnswerAction.cases.Proposal.make({ proposalId: "p", accept: true, reason: "" }),
    });

    expect(outcome(attached, as(NAV), proposal)).toEqual(DENIED);
  });
});

describe("escalation", () => {
  test.each([
    ["the Navigator", as(NAV), toUser, ["escalated"]],
    ["the user", user, toUser, DENIED],
    ["the Lead", as(LEAD), toUser, DENIED],
    ["the worker", as(WORKER), toUser, DENIED],
    ["a released Navigator", as(NAV), fold(toUser, "NavigatorReleased"), DENIED],
    ["the Navigator, a second time", as(NAV), escalated, ["E-ESCALATED"]],
    ["the Navigator, a question to the Lead", as(NAV), toLead, DENIED],
    ["the Navigator, an unknown question", as(NAV), attached, ["E-QUESTION"]],
    [
      "the Navigator, an answered question",
      as(NAV),
      apply(toUser, answer(), ctx({ binding: user })),
      ["E-QUESTION"],
    ],
  ] as const)("by %s", (_, binding, record, expected) => {
    expect(outcome(record, binding, escalate())).toEqual([...expected]);
  });

  test("escalating one question leaves the Navigator its others", () => {
    const two = ask(escalated, "user", "second");

    expect(outcome(two, as(NAV), answer("second"))).toEqual(["answered by navigator"]);
  });
});

describe("what the Navigator's own acts leave for its Watch Turns", () => {
  const prompt = (record: ConstellationRecord) =>
    watchPrompt(record, { leadTurns: 0, lastMessage: "", status: "", steered: false });

  test("a Watch Turn names an escalated question as the user's alone", () => {
    const two = ask(escalated, "user", "second");

    expect(prompt(two)).toContain(
      "A asks (questionId base, blocking, escalated: only the user answers): Which base?"
    );
    expect(prompt(two)).toContain("A asks (questionId second, blocking): Which base?");
  });

  test("an escalation is not the graph change that lifts the Navigator's exchange cap", () => {
    const steered = apply(
      toUser,
      C.Message.make({
        constellationId: CID,
        target: MessageTarget.cases.Lead.make({}),
        text: "Keep the old import path",
      }),
      ctx({ binding: as(NAV) })
    );

    const delivered = foldDecision(steered, [
      ConstellationEvent.cases.WorkerInputDelivered.make({
        constellationId: CID,
        revision: steered.graph.revision + 1,
        id: [...steered.sentMessages.keys()].at(-1)!,
        sessionId: LEAD,
        at: "2026-10-01T00:01:00.000Z",
      }),
    ]);

    const changedAt = (record: ConstellationRecord) =>
      [...(record.watch?.messaged.values() ?? [])].map((exchange) => exchange.changedAt);

    expect(changedAt(delivered)).toEqual([null]);
    expect(changedAt(apply(delivered, escalate(), ctx({ binding: as(NAV) })))).toEqual([null]);
  });
});
