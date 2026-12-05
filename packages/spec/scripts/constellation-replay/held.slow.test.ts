import { setDefaultTimeout, test } from "bun:test";
import {
  Attempt,
  AttemptCause,
  AttemptId,
  Constellation,
  ConstellationId,
  ConstellationNotification,
  ConstellationSettings,
  NotificationItem,
  Task,
  TaskId,
} from "../../../protocol/src/constellation/domain.ts";
import {
  MessageHold,
  MessageRoute,
  MessageTarget,
} from "../../../protocol/src/constellation/commands.ts";
import { DomainEvent } from "../../../protocol/src/events.ts";
import { HostId, SessionId, WorkspaceId } from "../../../protocol/src/ids.ts";
import type { ConstellationTrace } from "./index.ts";
import { expectVerdicts } from "./harness.testing.ts";

const host = HostId.make("lead-host");

const lead = SessionId.make("lead");

const first = SessionId.make("worker");

const second = SessionId.make("worker-2");

const constellationId = ConstellationId.make("graph");

const E = DomainEvent.cases;

const time = "2026-10-01T00:00:00Z";

const graph = { constellationId, revision: 1 };

const A = TaskId.make("A");

const a1 = AttemptId.make("attempt");

const a2 = AttemptId.make("attempt-2");

const attempt = (id: AttemptId, sessionId: SessionId, cause: Attempt["cause"]) =>
  E.AttemptStarted.make({
    ...graph,
    attempt: new Attempt({
      id,
      taskId: A,
      revision: 1,
      cause,
      by: lead,
      sessionId,
      hostId: host,
      worktree: `/temp/${id}`,
      branch: "polaris/graph/A",
      base: "base",
      state: "working",
      claimedAt: null,
      approvedByUserAt: null,
      handedUpAt: null,
      handedUpReason: null,
      nudgedAt: null,
      startedAt: time,
    }),
  });

const initial = [
  E.ConstellationStarted.make({
    ...graph,
    constellation: new Constellation({
      id: constellationId,
      workspaceId: WorkspaceId.make("workspace"),
      hostId: host,
      leadSessionId: lead,
      name: "Graph",
      state: "planning",
      revision: 0,
      settings: new ConstellationSettings({}),
      tasks: [],
      attempts: [],
      pendingNotifications: [],
      createdAt: time,
      updatedAt: time,
    }),
  }),
  E.TaskDeclared.make({
    ...graph,
    task: new Task({
      id: A,
      title: "A",
      brief: "Build A",
      kind: "task",
      revision: 1,
      canceled: false,
    }),
  }),
  E.ConstellationStateChanged.make({ ...graph, state: "running" }),
];

const batch = (events: ReadonlyArray<DomainEvent>) => ({ hostId: host, events });

const trace = (batches: ConstellationTrace["batches"]): ConstellationTrace => ({
  version: 1,
  ownerHostId: host,
  batches,
});

const id = "held";

/** A message to A's lost Attempt is held, routed as A's next Attempt starts, then delivered (ENG-1145). */
const held = (deliveries: ReadonlyArray<SessionId>, routed = true) =>
  trace([
    batch(initial),
    batch([attempt(a1, first, AttemptCause.cases.Initial.make({}))]),
    {
      ...batch([
        E.AttemptSettled.make({
          ...graph,
          attemptId: a1,
          attemptRevision: 2,
          outcome: "lost",
          reason: "10 min silent",
        }),
        E.NotificationQueued.make({
          ...graph,
          notification: new ConstellationNotification({
            id: "settled",
            queuedAt: time,
            item: NotificationItem.cases.Settled.make({ attemptId: a1, state: "lost" }),
          }),
        }),
      ]),
      context: { offlineSessionIds: [], commanded: true },
    },
    batch([
      E.OperatorMessageSent.make({
        ...graph,
        id,
        authority: "conversation",
        target: MessageTarget.cases.Worker.make({ attemptId: a1 }),
        text: "Use the v2 feed",
        questionId: null,
      }),
      E.OperatorMessageHeld.make({
        ...graph,
        id,
        hold: MessageHold.cases.NextAttempt.make({ taskId: A, after: a1 }),
      }),
    ]),
    batch([
      attempt(a2, second, AttemptCause.cases.Recover.make({ ref: a1 })),
      ...(routed
        ? [
            E.OperatorMessageRouted.make({
              ...graph,
              id,
              sessionId: second,
              route: MessageRoute.cases.Attempt.make({ attemptId: a2 }),
            }),
          ]
        : []),
    ]),
    ...deliveries.map((sessionId) =>
      batch([E.WorkerInputDelivered.make({ ...graph, id, sessionId, at: time })])
    ),
  ]);

setDefaultTimeout(600_000);

test("a held message replays: routed in the next Attempt's start, delivered to its recipient only, once", async () => {
  await expectVerdicts([
    ["held, routed and delivered to its recipient", held([second]), true],
    ["delivered to the settled Attempt's worker", held([first]), false],
    ["delivered twice", held([second, second]), false],
    ["the next Attempt started without routing the hold", held([], false), false],
  ]);
});
