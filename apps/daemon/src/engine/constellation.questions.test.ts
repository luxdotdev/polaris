import { describe, expect, test } from "bun:test";
import {
  AnswerAction,
  Claim,
  ConstellationEvent,
  ConstellationNotification,
  ConstellationQuestion,
  NotificationItem,
  QuestionDraft,
  ReviewAction,
  SessionId,
  TurnId,
  WorkerPlacement,
} from "@polaris/protocol";
import { Struct } from "effect";
import { statusOutline } from "../constellation/status.ts";
import { foldConstellation, type ConstellationRecord } from "../store/constellation.ts";
import {
  A,
  AT,
  C,
  CID,
  LEAD,
  apply,
  claimed,
  ctx,
  dispatched,
  draft,
  foldDecision,
  report,
} from "./constellation.testing.ts";
import { decideConstellation } from "./constellation.ts";

const toUser = ConstellationQuestion.make({
  id: "dmg-light-labels",
  to: "user",
  text: "Light or dark labels on the DMG background?",
  blocking: true,
});

const withQuestion = Claim.make(Struct.assign(report(), { questions: [toUser] }));

/** The Lead's digest delivers everything queued, as `delivery/local.ts` does. */
const digest = (record: ConstellationRecord) =>
  foldConstellation(
    record,
    ConstellationEvent.cases.LeadNotified.make({
      constellationId: CID,
      revision: record.graph.revision + 1,
      leadSessionId: LEAD,
      items: record.graph.pendingNotifications.map((n) => n.id),
      turnId: TurnId.make("t-digest"),
    }),
    AT
  )!;

const answer = (record: ConstellationRecord, binding = ctx()) =>
  decideConstellation(
    record,
    C.Answer.make({
      constellationId: CID,
      action: AnswerAction.cases.Question.make({
        attemptId: record.graph.attempts[0]!.id,
        questionId: toUser.id,
        text: "Light",
      }),
    }),
    binding
  );

const review = (record: ConstellationRecord, action: ReviewAction, context = ctx()) => {
  const attempt = record.graph.attempts[0]!;

  return apply(
    record,
    C.Review.make({
      constellationId: CID,
      attemptId: attempt.id,
      revision: attempt.revision,
      action,
    }),
    context
  );
};

const open = (record: ConstellationRecord) => record.graph.openQuestions.map((q) => q.question.id);

describe("a question raised at Claim time (ENG-265)", () => {
  test("stays open after the Lead's digest empties the delivery queue", () => {
    const record = digest(claimed(dispatched(), withQuestion));

    expect(record.graph.pendingNotifications).toEqual([]);
    expect(open(record)).toEqual([toUser.id]);
    expect(statusOutline(record)).toContain(`Question ${toUser.id}`);
  });

  test("the Lead still can't answer it; the user's answer closes it", () => {
    const record = digest(claimed(dispatched(), withQuestion));

    expect(
      answer(record, ctx({ binding: { kind: "session", sessionId: LEAD } })).rejection?.findings[0]
        ?.code
    ).toBe("E-AUTHORITY");

    const decision = answer(record);
    expect(decision.rejection).toBeNull();

    let next = record;

    for (const event of decision.events)
      if ("constellationId" in event) next = foldConstellation(next, event, AT)!;

    expect(open(next)).toEqual([]);
    expect(statusOutline(next)).not.toContain(`Question ${toUser.id}`);
  });
});

describe("open questions close when their Attempt settles (ENG-273)", () => {
  const settled = {
    accepted: (r: ConstellationRecord) =>
      review(r, ReviewAction.cases.Accept.make({ mergedHead: "head", receipts: [] })),
    "sent back": (r: ConstellationRecord) =>
      review(
        r,
        ReviewAction.cases.SendBack.make({
          reason: "Cleanup",
          worker: WorkerPlacement.cases.Existing.make({ sessionId: SessionId.make("worker") }),
        }),
        ctx({ attempts: [draft(A, "a2")] })
      ),
    stopped: (r: ConstellationRecord) =>
      review(r, ReviewAction.cases.Stop.make({ reason: "Not needed" })),
  };

  for (const [name, settle] of Object.entries(settled))
    test(`${name}: gone from status, and an answer is refused as closed`, () => {
      const record = settle(digest(claimed(dispatched(), withQuestion)));

      expect(open(record)).toEqual([]);
      expect(statusOutline(record)).not.toContain(`Question ${toUser.id}`);
      expect(answer(record).rejection?.findings[0]?.code).toBe("E-QUESTION-CLOSED");
    });

  test("a question asked while working closes when the worker is stopped", () => {
    const record = dispatched();
    const attempt = record.graph.attempts[0]!;

    const asked = apply(
      record,
      C.WorkerAsk.make({ constellationId: CID, attemptId: attempt.id, question: toUser }),
      ctx({ binding: { kind: "session", sessionId: attempt.sessionId } })
    );

    expect(open(asked)).toEqual([toUser.id]);

    const stopped = foldConstellation(
      asked,
      ConstellationEvent.cases.AttemptSettled.make({
        constellationId: CID,
        revision: asked.graph.revision + 1,
        attemptId: attempt.id,
        attemptRevision: attempt.revision + 1,
        outcome: "lost",
        reason: "stopped",
      }),
      AT
    )!;

    expect(open(stopped)).toEqual([]);
  });
});

describe("a question asked without an id (ENG-1234)", () => {
  const draftAsk = (record: ConstellationRecord, text: string) => {
    const attempt = record.graph.attempts[0]!;

    return apply(
      record,
      C.WorkerAsk.make({
        constellationId: CID,
        attemptId: attempt.id,
        question: QuestionDraft.make({ to: "lead", text, blocking: false }),
      }),
      ctx({ binding: { kind: "session", sessionId: attempt.sessionId } })
    );
  };

  test("gets q1, then q2 after q1 was answered and left the open set", () => {
    const first = draftAsk(dispatched(), "Which base?");
    const attemptId = first.graph.attempts[0]!.id;

    expect(first.graph.openQuestions.map((q) => q.question.id)).toEqual(["q1"]);

    const answered = apply(
      first,
      C.Answer.make({
        constellationId: CID,
        action: AnswerAction.cases.Question.make({ attemptId, questionId: "q1", text: "main" }),
      })
    );

    expect(answered.graph.openQuestions).toEqual([]);

    const second = draftAsk(answered, "Which port?");

    expect(second.graph.openQuestions.map((q) => [q.question.id, q.question.text])).toEqual([
      ["q2", "Which port?"],
    ]);
  });

  test("counts past an explicit q-id the Attempt used", () => {
    const record = dispatched();
    const attempt = record.graph.attempts[0]!;

    const explicit = apply(
      record,
      C.WorkerAsk.make({
        constellationId: CID,
        attemptId: attempt.id,
        question: ConstellationQuestion.make({ id: "q4", to: "lead", text: "A?", blocking: false }),
      }),
      ctx({ binding: { kind: "session", sessionId: attempt.sessionId } })
    );

    expect(draftAsk(explicit, "B?").graph.openQuestions.map((q) => q.question.id)).toEqual([
      "q4",
      "q5",
    ]);
  });
});

describe("a question id from before the 128-character limit (ENG-1779)", () => {
  const long = (tail: string) => `${"legacy-".repeat(30)}${tail}`;

  /** The questions under `ids`, as an older Daemon's log holds them: this one refuses the ids. */
  const asked = (...ids: ReadonlyArray<string>) =>
    ids.reduce((record, id) => {
      const revision = record.graph.revision + 1;

      return foldConstellation(
        record,
        ConstellationEvent.cases.NotificationQueued.make({
          constellationId: CID,
          revision,
          notification: new ConstellationNotification({
            id: `n-${revision}`,
            queuedAt: AT,
            item: NotificationItem.cases.Question.make({
              attemptId: record.graph.attempts[0]!.id,
              question: ConstellationQuestion.make(
                Struct.assign(toUser, { id, to: "lead" as const })
              ),
            }),
          }),
        }),
        AT
      )!;
    }, dispatched());

  const answerAs = (record: ConstellationRecord, questionId: string) =>
    decideConstellation(
      record,
      C.Answer.make({
        constellationId: CID,
        action: AnswerAction.cases.Question.make({
          attemptId: record.graph.attempts[0]!.id,
          questionId,
          text: "Light",
        }),
      }),
      ctx({ binding: { kind: "session", sessionId: LEAD } })
    );

  const shownIn = (record: ConstellationRecord) =>
    /Question ("[^"]+")/.exec(statusOutline(record))![1]!;

  test("is answered by the id status shows, quoted or not", () => {
    const record = asked(long("one"));
    const shown = shownIn(record);

    expect(shown.length).toBeLessThan(long("one").length);

    for (const copied of [shown, shown.slice(1, -1), long("one")]) {
      const decision = answerAs(record, copied);

      expect(decision.rejection).toBeNull();
      expect(foldDecision(record, decision.events).graph.openQuestions).toEqual([]);
    }
  });

  test("is refused when two open questions show the same id", () => {
    const record = asked(long("one"), long("two"));

    expect(answerAs(record, shownIn(record)).rejection?.findings[0]?.code).toBe("E-QUESTION");
  });
});
