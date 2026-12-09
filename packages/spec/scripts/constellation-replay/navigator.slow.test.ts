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
import { SessionNotification } from "../../../protocol/src/notification.ts";
import { TurnTrigger } from "../../../protocol/src/turnTrigger.ts";
import { decodeConstellationTrace, type ConstellationTrace } from "./index.ts";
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
  endedAt: string | null = null,
  overrides: Partial<
    Pick<
      Turn,
      "status" | "finalWatchInterrupted" | "interruptRequestedAt" | "prompt" | "replyPreview"
    >
  > = {}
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
    ...overrides,
  });

const leadTurnEnded = (id: string) =>
  E.TurnEnded.make({
    turn: turn(id, lead, null, time),
  });

const ceiling = new Date(Date.parse(time) + 30 * 60_000).toISOString();

/** A Watch Turn as it is committed: the Turn begins on the Navigator with the event that records it. */
const watch = (
  id: string,
  leadTurns: ReadonlyArray<string>,
  begins = true,
  at = ceiling,
  final = false,
  retry?: number
) => {
  const leadTurnIds = leadTurns.map((t) => TurnId.make(t));

  const receipt = {
    ...graph,
    navigatorSessionId: navigator,
    turnId: TurnId.make(id),
    leadTurnIds,
    steered: false,
    at,
  };

  const recorded = E.NavigatorWatched.make(
    retry === undefined ? receipt : { ...receipt, preparedRevision: retry }
  );

  const triggerFields = { constellationId, leadTurnIds, sinceRevision: 1 };

  const trigger = TurnTrigger.cases.WatchTurn.make(
    final ? { ...triggerFields, final } : triggerFields
  );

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

test("a final Watch redelivering an open question retains its recovered steer revision", async () => {
  const captured = decodeConstellationTrace(
    await Bun.file(new URL("./recovered-question-final.trace.json", import.meta.url)).text()
  );

  const wrongRevision = captured.batches.map((batch) => ({
    ...batch,
    events: batch.events.map((event) =>
      DomainEvent.guards.NavigatorWatched(event) && !event.steered
        ? E.NavigatorWatched.make({ ...event, preparedRevision: event.revision })
        : event
    ),
  }));

  await expectVerdicts([
    ["final receipt names the recovered question's preparation", captured, true],
    ["final receipt names another revision", { ...captured, batches: wrongRevision }, false],
  ]);
});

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

test("an empty end or rider cannot justify a standalone Watch even at the ceiling", async () => {
  const ended = batch([
    E.TurnEnded.make({
      replyPreviewKnown: true,
      turn: turn("empty", lead, null, time, { replyPreview: null }),
    }),
    E.TurnEnded.make({
      replyPreviewKnown: true,
      turn: turn(
        "rider",
        lead,
        TurnTrigger.cases.ConstellationDigest.make({ constellationId }),
        time,
        { replyPreview: "The plan is unchanged." }
      ),
    }),
  ]);

  const replay = (...events: ConstellationTrace["batches"]) =>
    decodeConstellationTrace(
      JSON.stringify(trace([batch([...started, attached]), ended, ...events]))
    );

  await expectVerdicts([
    ["nothing sets the ceiling", replay(batch(watch("extra", ["rider"]))), false],
    [
      "a real wake includes the rider but not the empty end",
      replay(batch([direct]), batch(watch("direct", ["rider"], true, time))),
      true,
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
        batch(watch("final", ["lead-1", "lead-2"], true, time, true)),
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

const liveNavigator = batch([E.TurnStarted.make({ turn: turn("in-flight", navigator) })]);

const steerWindow = (ids: ReadonlyArray<string>, at = ceiling) => ({
  ...graph,
  revision: 10,
  navigatorSessionId: navigator,
  turnId: TurnId.make("in-flight"),
  leadTurnIds: ids.map((id) => TurnId.make(id)),
  steered: true,
  at,
});

const prepared = (ids: ReadonlyArray<string>, at = ceiling) =>
  E.NavigatorWatched.make({
    ...steerWindow(ids, at),
    phase: "prepared",
    prefix: {
      snapshotRevision: 9,
      turnEnds: ids.map((id) => ({ turnId: TurnId.make(id), endedAt: time })),
      questionKeys: [],
      signalRevisions: [],
    },
  });

const settled = (ids: ReadonlyArray<string>, recovered = false, at = ceiling) => {
  const receipt = { ...steerWindow(ids, at), revision: 12, preparedRevision: 10 };

  return E.NavigatorWatched.make(recovered ? { ...receipt, phase: "recovered" } : receipt);
};

test("a receipt after release spends only its prepared prefix, never the final Watch Turn", async () => {
  const ended = batch([leadTurnEnded("old")]);

  const handover = E.LeadChanged.make({
    ...graph,
    from: lead,
    to: worker,
    summary: "",
    requestId: null,
  });

  const next = E.TurnEnded.make({ turn: turn("new", worker, null, time) });
  const releaseBatch = batch([completed, release("completed", true)]);
  const accepted = batch([settled(["old"])]);

  const pendingFinal = [
    ...navigated,
    liveNavigator,
    ended,
    batch([prepared(["old"])]),
    batch([handover, next]),
    releaseBatch,
    accepted,
  ];

  const final = (ids: ReadonlyArray<string>) => batch(watch("final", ids, true, time, true));

  await expectVerdicts([
    ["the final Watch covers the newer Lead end", trace([...pendingFinal, final(["new"])]), true],
    [
      "the accepted steer did not cover the newer Lead end",
      trace([...pendingFinal, final([])]),
      false,
    ],
    [
      "a receipt cannot invent a preparation",
      trace([...navigated, liveNavigator, ended, accepted]),
      false,
    ],
    [
      "an outstanding steer cannot change the saved prefix",
      trace([
        ...navigated,
        liveNavigator,
        ended,
        batch([prepared(["old"])]),
        batch([handover, next]),
        releaseBatch,
        batch([settled(["old", "new"])]),
      ]),
      false,
    ],
  ]);
});

const toLead = E.OperatorMessageSent.make({
  ...graph,
  id: "reply-request",
  authority: "conversation",
  target: MessageTarget.cases.Lead.make({}),
  text: "Check the result.",
  by: "navigator",
});

const leadInput = (turnId: string) =>
  E.WorkerInputDelivered.make({
    ...graph,
    id: toLead.id,
    sessionId: lead,
    at: new Date(Date.parse(time) + 5000).toISOString(),
    turnId: TurnId.make(turnId),
  });

test("late Lead receipt wakes its existing Turn and lets recovery redeliver only that reply", async () => {
  const ended = batch([leadTurnEnded("routine"), leadTurnEnded("reply")]);
  const working = batch([E.TurnStarted.make({ turn: turn("reply", lead) }), toLead]);
  const delivered = [...navigated, liveNavigator, working, ended, batch([leadInput("reply")])];

  const recovered = [
    ...delivered,
    batch([prepared(["routine", "reply"], time)]),
    batch([settled(["routine", "reply"], true, time)]),
  ];

  const retried = (revision?: number) =>
    batch(watch("retry", ["reply"], true, time, false, revision));

  await expectVerdicts([
    [
      "the receipt wakes the existing Turn without another TurnStarted",
      trace([...delivered, batch(watch("direct-reply", ["routine", "reply"], true, time))]),
      true,
    ],
    [
      "a receipt that names another Turn does not wake this digest",
      trace([
        ...navigated,
        batch([toLead]),
        ended,
        batch([leadInput("other")]),
        batch(watch("wrong-reply", ["routine", "reply"], true, time)),
      ]),
      false,
    ],
    [
      "recovery keeps the correlated reply under the same delivery ID",
      trace([...recovered, retried(10)]),
      true,
    ],
    ["recovery cannot lose the delivery ID", trace([...recovered, retried()]), false],
  ]);
});

test("standalone and steer-recovery Watch Turns replay repeated interruption at launch", async () => {
  const id = "watch";
  const leadTurnIds = [TurnId.make("reply")];

  const trigger = TurnTrigger.cases.WatchTurn.make({
    constellationId,
    leadTurnIds,
    sinceRevision: 1,
  });

  const ended = batch([leadTurnEnded("reply")]);
  const woke = [...navigated, ended, batch([direct])];
  const delivered = [...woke, batch(watch(id, ["reply"], true, time))];

  const recoveredSteer = [
    ...navigated,
    liveNavigator,
    batch([toLead]),
    ended,
    batch([leadInput("reply"), prepared(["reply"], time)]),
    batch([settled(["reply"], true, time)]),
    batch(watch(id, ["reply"], true, time, false, 10)),
  ];

  const interrupted = (interruptRequestedAt: string | null = null) =>
    batch([
      E.TurnEnded.make({
        turn: turn(id, navigator, trigger, time, {
          status: "interrupted",
          finalWatchInterrupted: true,
          interruptRequestedAt,
        }),
      }),
    ]);

  const start = (prompt = "", marked = false) =>
    batch([
      E.TurnStarted.make({
        turn: turn(id, navigator, trigger, null, {
          prompt,
          finalWatchInterrupted: marked,
        }),
      }),
    ]);

  const completed = batch([E.TurnEnded.make({ turn: turn(id, navigator, trigger, time) })]);
  const ranTwice = [interrupted(), start(), interrupted(), start(), completed];
  const nextDigest = batch([leadTurnEnded("next")]);

  const replyEndsAgain = batch([
    E.TurnStarted.make({ turn: turn("reply", lead) }),
    leadTurnEnded("reply"),
    direct,
  ]);

  const stopped = batch([
    E.TurnEnded.make({
      turn: turn(id, navigator, trigger, time, {
        status: "interrupted",
        interruptRequestedAt: time,
      }),
    }),
  ]);

  await expectVerdicts([
    [
      "an interruption alone queues the original Watch Turn",
      trace([...delivered, interrupted()]),
      true,
    ],
    [
      "the user can replace the interrupted Watch",
      trace([...delivered, interrupted(), liveNavigator]),
      true,
    ],
    [
      "a newer ordinary Turn on the Navigator supersedes the queued continuation",
      trace([...delivered, interrupted(), liveNavigator, start()]),
      false,
    ],
    ["routine Watch Turn resumes twice", trace([...delivered, ...ranTwice]), true],
    ["steer-recovery Watch Turn resumes twice", trace([...recoveredSteer, ...ranTwice]), true],
    [
      "startup cannot change the original prompt",
      trace([...delivered, interrupted(), start("rewritten")]),
      false,
    ],
    [
      "startup clears the interruption marker",
      trace([...delivered, interrupted(), start("", true)]),
      false,
    ],
    [
      "user-requested Stop cannot be marked recoverable",
      trace([...delivered, interrupted(time)]),
      false,
    ],
    [
      "user-requested Stop does not resume automatically",
      trace([...delivered, stopped, start()]),
      false,
    ],
    [
      "an explicit Continue can reopen a stopped Turn",
      trace([
        ...delivered,
        stopped,
        { ...start(), context: { commanded: true, offlineSessionIds: [] } },
      ]),
      true,
    ],
    [
      "a new due standalone Turn cannot replace a recoverable Watch Turn",
      trace([...delivered, interrupted(), nextDigest, batch(watch("new", ["next"]))]),
      false,
    ],
    [
      "a continued Turn cannot spend a second receipt even with a fresh wake",
      trace([...delivered, interrupted(), replyEndsAgain, batch(watch(id, ["reply"], true, time))]),
      false,
    ],
  ]);
});

test("a Daemon interruption of the final Watch Turn replays with one receipt and the same Turn ID", async () => {
  const id = "final";

  const trigger = TurnTrigger.cases.WatchTurn.make({
    constellationId,
    leadTurnIds: [],
    sinceRevision: 1,
    final: true,
  });

  const released = [...navigated, batch([completed, release("completed", true)])];
  const start = (turnId = id) => E.TurnStarted.make({ turn: turn(turnId, navigator, trigger) });

  const end = (recover: boolean) =>
    E.TurnEnded.make({
      turn: turn(
        id,
        navigator,
        trigger,
        time,
        recover ? { status: "interrupted", finalWatchInterrupted: true } : { status: "interrupted" }
      ),
    });

  const notify = batch([
    E.SessionNotified.make({
      sessionId: navigator,
      notification: new SessionNotification({
        id: `navigator-final-notify:${id}`,
        title: "Build complete",
        body: "The checks pass.",
        at: time,
        automatic: false,
        constellationId: null,
      }),
    }),
  ]);

  const delivered = [...released, batch(watch(id, [], true, time, true))];
  const interrupted = [...delivered, notify, batch([end(true)])];

  await expectVerdicts([
    [
      "same Turn completes after recovery",
      trace([
        ...interrupted,
        batch([start()]),
        batch([end(true)]),
        batch([start()]),
        batch([E.TurnEnded.make({ turn: turn(id, navigator, trigger, time) })]),
      ]),
      true,
    ],
    ["initial start without its receipt", trace([...released, batch([start()])]), false],
    ["recovery starts a new Turn ID", trace([...interrupted, batch([start("new")])]), false],
    [
      "recovery spends a second receipt",
      trace([...interrupted, batch(watch(id, [], true, time, true))]),
      false,
    ],
    [
      "the recovered Turn cannot notify again",
      trace([...interrupted, batch([start()]), notify]),
      false,
    ],
    [
      "operator Stop is not recovered",
      trace([...delivered, batch([end(false)]), batch([start()])]),
      false,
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
