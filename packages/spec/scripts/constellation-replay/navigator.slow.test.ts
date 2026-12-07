import { setDefaultTimeout, test } from "bun:test";
import {
  Attempt,
  AttemptCause,
  AttemptId,
  Constellation,
  ConstellationId,
  ConstellationNotification,
  ConstellationQuestion,
  ConstellationSettings,
  NotificationItem,
  Task,
  TaskId,
} from "../../../protocol/src/constellation/domain.ts";
import { MessageTarget } from "../../../protocol/src/constellation/commands.ts";
import { Turn } from "../../../protocol/src/domain.ts";
import { DomainEvent } from "../../../protocol/src/events.ts";
import { HostId, SessionId, TurnId, WorkspaceId } from "../../../protocol/src/ids.ts";
import { TurnTrigger } from "../../../protocol/src/turnTrigger.ts";
import type { ConstellationTrace } from "./index.ts";
import { expectVerdicts } from "./harness.testing.ts";

const host = HostId.make("lead-host");

const lead = SessionId.make("lead");

const navigator = SessionId.make("navigator");

const worker = SessionId.make("worker");

const constellationId = ConstellationId.make("graph");

const attemptId = AttemptId.make("attempt");

const E = DomainEvent.cases;

const time = "2026-10-01T00:00:00Z";

const graph = { constellationId, revision: 1 };

const task = new Task({
  id: TaskId.make("A"),
  title: "A",
  brief: "Build A",
  kind: "task",
  inspect: {},
  revision: 1,
  canceled: false,
});

const attached = E.NavigatorAttached.make({ ...graph, sessionId: navigator });

const started = [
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
      settings: new ConstellationSettings({ navigator: true }),
      tasks: [],
      attempts: [],
      pendingNotifications: [],
      createdAt: time,
      updatedAt: time,
    }),
  }),
];

const running = [
  E.TaskDeclared.make({ ...graph, task }),
  E.ConstellationStateChanged.make({ ...graph, state: "running" }),
];

const began = E.AttemptStarted.make({
  ...graph,
  attempt: new Attempt({
    id: attemptId,
    taskId: task.id,
    revision: 1,
    cause: AttemptCause.cases.Initial.make({}),
    by: lead,
    sessionId: worker,
    hostId: host,
    worktree: "/temp/A",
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

const turn = (
  id: string,
  sessionId: SessionId,
  trigger: TurnTrigger | null = null,
  endedAt: string | null = null
) =>
  new Turn({
    id: TurnId.make(id),
    sessionId,
    index: 1,
    prompt: "",
    trigger,
    attachments: [],
    model: null,
    effort: null,
    status: endedAt === null ? "working" : "completed",
    checkpointBefore: null,
    checkpointAfter: null,
    startedAt: time,
    endedAt,
  });

const leadTurnEnded = (id: string) =>
  E.TurnEnded.make({
    turn: turn(id, lead, null, time),
  });

const ceiling = new Date(Date.parse(time) + 30 * 60_000).toISOString();

/** A Watch Turn as it is committed: the Turn begins on the Navigator with the event that records it. */
const watch = (id: string, leadTurns: ReadonlyArray<string>, begins = true, at = ceiling) => {
  const leadTurnIds = leadTurns.map((t) => TurnId.make(t));

  const recorded = E.NavigatorWatched.make({
    ...graph,
    navigatorSessionId: navigator,
    turnId: TurnId.make(id),
    leadTurnIds,
    steered: false,
    at,
  });

  const trigger = TurnTrigger.cases.WatchTurn.make({
    constellationId,
    leadTurnIds,
    sinceRevision: 1,
  });

  return begins
    ? [E.TurnStarted.make({ turn: turn(id, navigator, trigger) }), recorded]
    : [recorded];
};

const direct = E.OperatorMessageSent.make({
  ...graph,
  id: "direct",
  authority: "conversation",
  target: MessageTarget.cases.Navigator.make({}),
  text: "Check the input format.",
  by: "lead",
});

const completed = E.ConstellationStateChanged.make({ ...graph, state: "completed" });

const release = (reason: "completed" | "canceled", finalWatch = false) =>
  E.NavigatorReleased.make({ ...graph, sessionId: navigator, reason, finalWatch });

const released = release("completed");

/** A question as the decider writes it under a live Navigator; `routedTo` says otherwise. */
const asked = (
  to: "user" | "lead",
  routedTo: "navigator" | "user" | null = to === "user" ? "navigator" : null
) =>
  E.NotificationQueued.make({
    ...graph,
    notification: new ConstellationNotification({
      id: "q",
      queuedAt: time,
      item: NotificationItem.cases.Question.make({
        attemptId,
        question: new ConstellationQuestion({ id: "q1", to, text: "Which base?", blocking: true }),
        routedTo,
      }),
    }),
  });

const answer = (by: "user" | "lead" | "navigator") =>
  E.OperatorMessageSent.make({
    ...graph,
    id: `answer-${by}`,
    authority: "conversation",
    target: MessageTarget.cases.Worker.make({ attemptId }),
    text: "main",
    questionId: "q1",
    by,
  });

const escalated = E.QuestionEscalated.make({ ...graph, attemptId, questionId: "q1" });

const batch = (events: ReadonlyArray<DomainEvent>) => ({ hostId: host, events });

const trace = (batches: ConstellationTrace["batches"]): ConstellationTrace => ({
  version: 1,
  ownerHostId: host,
  batches,
});

const navigated = [batch([...started, attached]), batch(running)];

setDefaultTimeout(600_000);

test("a Navigator replays as attached once, never the Lead, and released with the end", async () => {
  await expectVerdicts([
    ["released with the completion", trace([...navigated, batch([completed, released])]), true],
    ["a completion that keeps its Navigator", trace([...navigated, batch([completed])]), false],
    [
      "a release with the reserved reason canceled",
      trace([...navigated, batch([completed, release("canceled")])]),
      false,
    ],
    [
      "a second Navigator",
      trace([...navigated, batch([E.NavigatorAttached.make({ ...graph, sessionId: worker })])]),
      false,
    ],
    [
      "a handover to the Navigator",
      trace([
        ...navigated,
        batch([
          E.LeadChanged.make({ ...graph, from: lead, to: navigator, summary: "", requestId: null }),
        ]),
      ]),
      false,
    ],
  ]);
});

test("Watch Turns replay as one per window of ended Lead Turns", async () => {
  const ended = batch([leadTurnEnded("lead-1"), leadTurnEnded("lead-2")]);

  await expectVerdicts([
    [
      "a routine Turn cannot justify a watch below the ceiling",
      trace([...navigated, ended, batch(watch("early", ["lead-1", "lead-2"], true, time))]),
      false,
    ],
    [
      "completion releases authority but takes the digest on one final wake",
      trace([
        ...navigated,
        ended,
        batch([completed, release("completed", true)]),
        batch(watch("final", ["lead-1", "lead-2"], true, time)),
      ]),
      true,
    ],
    [
      "a direct Lead message wakes with the digest before the ceiling",
      trace([
        ...navigated,
        ended,
        batch([direct]),
        batch(watch("direct", ["lead-1", "lead-2"], true, time)),
      ]),
      true,
    ],
    [
      "one Watch Turn for two Lead Turns",
      trace([...navigated, ended, batch(watch("watch-1", ["lead-1", "lead-2"]))]),
      true,
    ],
    [
      "Continue removes the interrupted end until the same Lead Turn ends again",
      trace([
        ...navigated,
        batch([leadTurnEnded("continued")]),
        batch([E.TurnStarted.make({ turn: turn("continued", lead) }), direct]),
        batch(watch("direct", [], true, time)),
        batch([leadTurnEnded("continued")]),
        batch(watch("continued-result", ["continued"])),
      ]),
      true,
    ],
    [
      "two Watch Turns in one window",
      trace([
        ...navigated,
        ended,
        batch(watch("watch-1", ["lead-1"])),
        batch(watch("watch-2", ["lead-2"])),
      ]),
      false,
    ],
    [
      "a Watch Turn that never began",
      trace([...navigated, ended, batch(watch("watch-1", ["lead-1", "lead-2"], false))]),
      false,
    ],
    [
      "a Watch Turn after release",
      trace([
        ...navigated,
        ended,
        batch([completed, released]),
        batch(watch("watch-1", ["lead-1", "lead-2"])),
      ]),
      false,
    ],
    [
      "a Watch Turn for a question routed to the Navigator alone",
      trace([...navigated, batch([began]), batch([asked("user")]), batch(watch("watch-1", []))]),
      true,
    ],
    [
      "a Watch Turn for a question that fell back to the user alone",
      trace([
        ...navigated,
        batch([began]),
        batch([asked("user", "user")]),
        batch(watch("watch-1", [])),
      ]),
      false,
    ],
    [
      "a Watch Turn with nothing pending",
      trace([...navigated, batch(watch("watch-1", []))]),
      false,
    ],
    [
      "Lead Turns that ended without a Navigator",
      trace([batch(started), batch(running), ended]),
      true,
    ],
  ]);
});

test("answers replay against who may answer a question", async () => {
  const open = (to: "user" | "lead") => [...navigated, batch([began]), batch([asked(to)])];

  await expectVerdicts([
    [
      "the Navigator answers a question to the user",
      trace([...open("user"), batch([answer("navigator")])]),
      true,
    ],
    [
      "the user answers what the Navigator escalated",
      trace([...open("user"), batch([escalated]), batch([answer("user")])]),
      true,
    ],
    [
      "the Navigator answers what it escalated",
      trace([...open("user"), batch([escalated]), batch([answer("navigator")])]),
      false,
    ],
    [
      "the Lead answers a question to the user",
      trace([...open("user"), batch([answer("lead")])]),
      false,
    ],
    [
      "the Navigator answers a question to the Lead",
      trace([...open("lead"), batch([answer("navigator")])]),
      false,
    ],
    [
      "a Navigator's answer without a Navigator",
      trace([
        batch(started),
        batch(running),
        batch([began]),
        batch([asked("user", null)]),
        batch([answer("navigator")]),
      ]),
      false,
    ],
  ]);
});
