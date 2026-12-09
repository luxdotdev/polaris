import { expect, test } from "bun:test";
import {
  AttemptId,
  ConstellationNotification,
  ConstellationQuestion,
  DomainEvent,
  LEAD_QUESTION_ATTEMPT_ID,
  MessageTarget,
  NotificationItem,
  SessionId,
} from "@polaris/protocol";
import { constellationOf, LEAD } from "../preview/graph.ts";
import { applyEnvelopes } from "./fold.ts";
import { emptyConstellations } from "./types.ts";

const E = DomainEvent.cases;

const occurredAt = "2026-10-01T12:00:00Z";

test("a Lead handover lists only messages still in its own delivery queue", () => {
  const constellation = constellationOf();
  const graph = { constellationId: constellation.id };

  const events = [
    E.ConstellationStarted.make({ ...graph, revision: 1, constellation }),
    E.OperatorMessageSent.make({
      ...graph,
      revision: 2,
      id: "worker-message",
      authority: "conversation",
      target: MessageTarget.cases.All.make({}),
      text: "Check the documentation",
      by: "lead",
    }),
    E.OperatorMessageSent.make({
      ...graph,
      revision: 3,
      id: "navigator-message",
      authority: "conversation",
      target: MessageTarget.cases.Navigator.make({}),
      text: "Check the release decision",
      by: "lead",
    }),
    E.LeadChanged.make({
      ...graph,
      revision: 4,
      from: LEAD,
      to: SessionId.make("new-lead"),
      summary: "Handover",
    }),
  ];

  const model = applyEnvelopes(
    emptyConstellations,
    events.map((event, i) => ({ sequence: i + 1, occurredAt, event }))
  );

  const record = model.byId.get(constellation.id);

  expect(record?.handovers.at(-1)?.undelivered.map((message) => message.id)).toEqual([
    "worker-message",
  ]);
});

test.each(["Lead", "Worker"] as const)("an answer to the %s closes only its own question", (to) => {
  const constellation = constellationOf({ pendingNotifications: [] });
  const graph = { constellationId: constellation.id };
  const worker = AttemptId.make("att-B1-1");
  const lead = LEAD_QUESTION_ATTEMPT_ID;
  const questionId = "q1";

  const queued = (attemptId: AttemptId, revision: number) =>
    E.NotificationQueued.make({
      ...graph,
      revision,
      notification: new ConstellationNotification({
        id: `question:${attemptId}`,
        queuedAt: occurredAt,
        item: NotificationItem.cases.Question.make({
          attemptId,
          question: new ConstellationQuestion({
            id: questionId,
            to: "user",
            text: "Which base branch should I use?",
            blocking: true,
          }),
        }),
      }),
    });

  const events = [
    E.ConstellationStarted.make({ ...graph, revision: 1, constellation }),
    queued(lead, 2),
    queued(worker, 3),
    E.OperatorMessageSent.make({
      ...graph,
      revision: 4,
      id: "answer",
      authority: "conversation",
      target:
        to === "Lead"
          ? MessageTarget.cases.Lead.make({})
          : MessageTarget.cases.Worker.make({ attemptId: worker }),
      questionId,
      text: "Use main.",
      by: "user",
    }),
  ];

  const model = applyEnvelopes(
    emptyConstellations,
    events.map((event, i) => ({ sequence: i + 1, occurredAt, event }))
  );

  const record = model.byId.get(constellation.id)?.constellation;
  const other = to === "Lead" ? worker : lead;

  expect(record?.openQuestions?.map((q) => q.attemptId)).toEqual([other]);
  expect(record?.pendingNotifications.map((n) => n.id)).toEqual([`question:${other}`]);
});
