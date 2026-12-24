import { describe, expect, test } from "bun:test";
import {
  AttemptId,
  ConstellationNotification,
  ConstellationQuestion,
  constellationSummaryOf,
  DomainEvent,
  NotificationItem,
  type QuestionRoute,
  SessionId,
  StallAudit,
  TurnId,
} from "@polaris/protocol";
import { attempt, constellationOf, LEAD } from "../preview/graph.ts";
import { applyEnvelopes, startedRecord } from "./fold.ts";
import { leadQuestions } from "./questions.ts";

const E = DomainEvent.cases;

const c = constellationOf({ attempts: [attempt({ taskId: "B1", state: "working", minutes: 9 })] });

const graph = { constellationId: c.id };

const loaded = () => ({
  listed: new Map([[c.id, constellationSummaryOf(c)]]),
  byId: new Map([[c.id, startedRecord(c, 1)]]),
});

const envelope = (sequence: number, event: DomainEvent) => ({
  sequence,
  occurredAt: "2026-10-11T12:00:00Z",
  event,
});

const notified = (steered: boolean) =>
  E.LeadNotified.make({
    ...graph,
    revision: 40,
    leadSessionId: LEAD,
    items: [],
    turnId: TurnId.make("t-lead"),
    steered,
  });

describe("fold: K-ENG fields", () => {
  test("a digest keeps whether it was steered into a running Turn", () => {
    for (const steered of [true, false]) {
      const r = applyEnvelopes(loaded(), [envelope(2, notified(steered))]).byId.get(c.id);

      expect(r?.digests.at(-1)?.steered).toBe(steered);
    }
  });

  test("a digest keeps the stall audit it carried (ENG-1684)", () => {
    const audit = new StallAudit({ key: "k", working: [], gates: [], lead: true });

    const r = applyEnvelopes(loaded(), [
      envelope(2, E.LeadNotified.make({ ...notified(false), audit })),
      envelope(3, E.LeadNotified.make({ ...notified(false), revision: 41 })),
    ]).byId.get(c.id);

    expect(r?.digests.slice(-2).map((d) => d.audit?.lead ?? null)).toEqual([true, null]);
  });

  test("a failed settle keeps its reason, failure kind and reset", () => {
    const r = applyEnvelopes(loaded(), [
      envelope(
        2,
        E.AttemptSettled.make({
          ...graph,
          revision: 41,
          attemptId: AttemptId.make("att-B1-1"),
          attemptRevision: 3,
          outcome: "failed",
          reason: "Selected model is at capacity",
          failureKind: "capacity",
          resetsAt: "2026-10-11T14:00:00Z",
        })
      ),
    ]).byId.get(c.id);

    expect(r?.constellation.attempts.find((a) => a.id === "att-B1-1")).toMatchObject({
      state: "failed",
      settleReason: "Selected model is at capacity",
      failureKind: "capacity",
      resetsAt: "2026-10-11T14:00:00Z",
    });
  });
});

describe("fold: Inspection", () => {
  const id = AttemptId.make("att-B1-1");
  const target = { ...graph, attemptId: id, inspectionId: "i1", at: "2026-10-11T12:00:00Z" };

  const started = (inspectionId = "i1") =>
    E.InspectionStarted.make({
      ...target,
      inspectionId,
      revision: 41,
      attemptRevision: 3,
      sessionId: SessionId.make("inspector"),
      head: "head",
      accept: true,
    });

  const inspection = (events: ReadonlyArray<DomainEvent>) =>
    applyEnvelopes(
      loaded(),
      events.map((event, i) => envelope(2 + i, event))
    )
      .byId.get(c.id)
      ?.constellation.attempts.find((a) => a.id === id)?.inspection;

  test("a held Claim's Inspection is pending, then carries its verdict and why the merge was refused", () => {
    expect(inspection([started()])).toMatchObject({ state: "pending", accept: true });
    expect(
      inspection([
        started(),
        E.InspectionRecorded.make({
          ...target,
          revision: 42,
          attemptRevision: 4,
          verdict: "approve",
          route: "lead",
          reason: "Covers the criteria.",
          mergeRefusal: "The merge conflicts in a.ts",
        }),
      ])
    ).toMatchObject({
      state: "approved",
      reason: "Covers the criteria.",
      mergeRefusal: "The merge conflicts in a.ts",
    });
  });

  test("an ending that names an Inspection a newer Claim replaced leaves the current one pending", () => {
    const ended = E.InspectionEnded.make({
      ...target,
      revision: 43,
      attemptRevision: 5,
      cause: "lost",
      reason: "Its turn ended without a verdict",
    });

    expect(inspection([started("i2"), ended])?.state).toBe("pending");
    expect(inspection([started(), ended])).toMatchObject({ state: "lost" });
  });
});

describe("fold: a question to the user under a Navigator (ADR 0124)", () => {
  const quiet = constellationOf({
    attempts: [attempt({ taskId: "B1", state: "working", minutes: 9 })],
    pendingNotifications: [],
    openQuestions: [],
  });

  const B1 = AttemptId.make("att-B1-1");
  const NAV = SessionId.make("navigator");

  const asks = (id: string, routedTo: QuestionRoute | null) =>
    E.NotificationQueued.make({
      ...graph,
      revision: 40,
      notification: new ConstellationNotification({
        id: `n-${id}`,
        queuedAt: "2026-10-11T12:00:00Z",
        item: NotificationItem.cases.Question.make({
          attemptId: B1,
          question: new ConstellationQuestion({
            id,
            to: "user",
            text: "Which base?",
            blocking: true,
          }),
          routedTo,
        }),
      }),
    });

  /** The question ids pinned above the Lead's composer after `events`. */
  const pinned = (...events: ReadonlyArray<DomainEvent>) => {
    const record = applyEnvelopes(
      {
        listed: new Map([[quiet.id, constellationSummaryOf(quiet)]]),
        byId: new Map([[quiet.id, startedRecord(quiet, 1)]]),
      },
      events.map((event, i) => envelope(i + 2, event))
    ).byId.get(quiet.id);

    return leadQuestions(record!.constellation).map((q) => q.question.id);
  };

  test("one routed to the Navigator is hidden; one that fell back, or older than the routing, shows", () => {
    expect(pinned(asks("held", "navigator"))).toEqual([]);
    expect(pinned(asks("held", "navigator"), asks("fell", "user"), asks("old", null))).toEqual([
      "fell",
      "old",
    ]);
  });

  test("the Navigator's escalation shows that question, and only that one", () => {
    expect(
      pinned(
        asks("held", "navigator"),
        asks("other", "navigator"),
        E.QuestionEscalated.make({ ...graph, revision: 42, attemptId: B1, questionId: "held" })
      )
    ).toEqual(["held"]);
  });

  test("a released Navigator's questions all show", () => {
    expect(
      pinned(
        asks("held", "navigator"),
        asks("other", "navigator"),
        E.NavigatorReleased.make({ ...graph, revision: 42, sessionId: NAV, reason: "archived" })
      )
    ).toEqual(["held", "other"]);
  });
});
