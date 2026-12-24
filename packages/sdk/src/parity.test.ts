/**
 * Projection parity: one log folded by the Daemon's read model and by both SDK
 * feeds ends in the same Agent Session and Turns, whichever Snapshot the session feed starts from.
 */
import { expect, test } from "bun:test";
import {
  AgentSession,
  ConstellationId,
  ContextUsage,
  TaskId,
  TurnTrigger,
  DomainEvent,
  EventEnvelope,
  HostStreamItem,
  PullRequestRef,
  RepoRef,
  Sequence,
  SessionId,
  SessionStreamItem,
  Turn,
  TurnDetail,
  TurnId,
  TurnItem,
  Workspace,
  WorkspaceId,
} from "@polaris/protocol";
import { emptyModel, project } from "../../../apps/daemon/src/store/model.ts";
import { sessionOnlyEventTypes } from "../../../apps/daemon/src/store/eventStreams.ts";
import { applySessionItem, type SessionState } from "./sessionView.ts";
import { applyHostItem, emptyHostState, type HostState } from "./hostView.ts";

const id = SessionId.make("s1");

const workspaceId = WorkspaceId.make("w1");

const time = (second: number) => `2026-12-23T12:00:${String(second).padStart(2, "0")}.000Z`;

const workspace = new Workspace({
  id: workspaceId,
  path: "/repo",
  name: "repo",
  isGitRepo: true,
  worktreeRoot: "/repo.worktrees",
  hidden: false,
  registeredAt: time(0),
});

const session = new AgentSession({
  id,
  workspaceId,
  harness: "claude",
  title: "Session",
  cwd: "/repo",
  worktreeId: null,
  state: "idle",
  permissionMode: "supervised",
  model: null,
  effort: null,
  celestial: "mars",
  parentSessionId: null,
  forkedFromTurnId: null,
  harnessCursor: null,
  turnCount: 0,
  contextUsage: null,
  lastError: null,
  createdAt: time(0),
  updatedAt: time(0),
});

const turn = (n: number, fields: Partial<typeof Turn.Type> = {}) =>
  new Turn({
    id: TurnId.make(`t${n}`),
    sessionId: id,
    index: n,
    prompt: `prompt ${n}`,
    attachments: [],
    model: null,
    effort: null,
    status: "working",
    checkpointBefore: null,
    checkpointAfter: null,
    startedAt: time(n),
    endedAt: null,
    ...fields,
  });

const done = (n: number, reply: string) =>
  turn(n, { status: "completed", endedAt: time(n), replyPreview: reply });

const on = { sessionId: id };

const says = (n: number, itemId: string, text: string) =>
  DomainEvent.cases.TurnItemCompleted.make({
    ...on,
    turnId: turn(n).id,
    item: TurnItem.cases.AssistantMessage.make({ id: itemId, text }),
    subagentId: null,
  });

const { cases } = DomainEvent;

const log: ReadonlyArray<DomainEvent> = [
  cases.WorkspaceRegistered.make({ workspace }),
  cases.SessionCreated.make({ session, actor: null }),
  cases.SessionPinned.make({ ...on, pinnedAt: time(1) }),
  cases.SessionRenamed.make({ ...on, title: "Renamed" }),
  cases.SessionCursorUpdated.make({ ...on, harnessCursor: "c1" }),
  cases.SessionPermissionModeChanged.make({ ...on, permissionMode: "auto" }),
  cases.SessionModelChanged.make({ ...on, model: null, effort: "high", serviceTier: "priority" }),
  cases.SessionSetupChanged.make({
    ...on,
    setup: {
      id: "setup",
      constellationId: ConstellationId.make("c1"),
      taskId: TaskId.make("A1"),
      command: "bun install",
      cwd: "/repo",
      fingerprint: null,
      status: "running",
      output: "",
      exitCode: null,
      startedAt: time(1),
      endedAt: null,
    },
  }),
  cases.SessionResumeAtResetChanged.make({ ...on, resumeAtReset: true }),
  cases.SessionGrantRemembered.make({ ...on, workspaceId, kind: "start", scope: "session" }),
  cases.SessionGrantRemembered.make({ ...on, workspaceId, kind: "start", scope: "workspace" }),
  cases.TurnStarted.make({ turn: turn(0) }),
  cases.SessionStateChanged.make({ ...on, state: "working", reason: null }),
  cases.InterruptRequested.make({ ...on, turnId: turn(0).id, requestedAt: time(2) }),
  cases.InterruptUnconfirmed.make({ ...on, turnId: turn(0).id, at: time(3) }),
  cases.CheckpointRecorded.make({ ...on, turnId: turn(0).id, ref: "r/before", commit: "a" }),
  // Two replies in one Turn: a feed may open between them.
  says(0, "m1", "a first draft"),
  says(0, "m2", "first reply"),
  cases.TurnEnded.make({ turn: done(0, "first reply") }),
  cases.SessionContextUsed.make({
    ...on,
    usage: new ContextUsage({ usedTokens: 10, windowTokens: 100 }),
  }),
  cases.SessionCompacted.make({
    ...on,
    compaction: { turnId: null, trigger: "auto", beforeTokens: 10, afterTokens: 2, at: time(4) },
  }),
  cases.SessionReplySuggested.make({
    ...on,
    reply: { turnId: turn(0).id, text: "go on", source: "harness" },
  }),
  cases.TurnsAccepted.make({
    ...on,
    throughTurnId: turn(0).id,
    throughIndex: 0,
    throughUserTurn: 1,
    revertLaterTurns: false,
    acceptedBy: "Mac",
  }),
  cases.TurnStarted.make({ turn: turn(1) }),
  // Stale: a newer Turn has started.
  cases.SessionReplySuggested.make({
    ...on,
    reply: { turnId: turn(0).id, text: "late", source: "harness" },
  }),
  says(1, "m3", "second reply"),
  cases.TurnEnded.make({ turn: done(1, "second reply") }),
  cases.SessionPinned.make({ ...on, pinnedAt: null }),
  cases.SessionStartLimitChanged.make({ ...on, limit: 3 }),
  cases.SessionPullRequestLinked.make({
    ...on,
    pullRequest: new PullRequestRef({
      repo: new RepoRef({ host: "github.com", owner: "acme", name: "repo" }),
      number: 7,
    }),
  }),
  cases.SessionBackgroundTasksChanged.make({ ...on, tasks: [], reportsPending: true }),
  cases.SessionStateChanged.make({ ...on, state: "limited", reason: null, resetsAt: time(50) }),
];

const envelopes = log.map(
  (event, index) =>
    new EventEnvelope({
      sequence: Sequence.make(index + 1),
      occurredAt: time(index + 1),
      commandId: null,
      event,
    })
);

const daemon = (through: ReadonlyArray<EventEnvelope>) =>
  through.reduce(project, emptyModel).sessions.get(id)!;

/** The session feed of a Client that subscribed after the log's first `opened` events. */
const sessionFeed = (through: ReadonlyArray<EventEnvelope>, opened: number) =>
  through
    .slice(opened)
    .map((envelope) => SessionStreamItem.cases.Event.make({ envelope }))
    .reduce<SessionState | null>(
      applySessionItem,
      applySessionItem(
        null,
        SessionStreamItem.cases.Snapshot.make({
          sequence: through[opened - 1]!.sequence,
          session: daemon(through.slice(0, opened)).session,
          turns: daemon(through.slice(0, opened)).turns.map(
            (opening) => new TurnDetail({ turn: opening, items: [], subagents: [] })
          ),
          pendingApprovals: [],
        })
      )
    )!;

const hostFeed = (through: ReadonlyArray<EventEnvelope>): HostState =>
  through
    .map((envelope) => HostStreamItem.cases.Event.make({ envelope }))
    .reduce(applyHostItem, emptyHostState);

/** Turns without a working one's reply preview, which feeds leave until the end (README.md). */
const settled = (turns: ReadonlyArray<Turn>) =>
  turns.map((each) =>
    each.status === "working" ? new Turn(Object.assign({}, each, { replyPreview: null })) : each
  );

test("the session feed matches the Daemon after every event, from every Snapshot", () => {
  for (let opened = 2; opened <= envelopes.length; opened++)
    for (let end = opened; end <= envelopes.length; end++) {
      const record = daemon(envelopes.slice(0, end));
      const view = sessionFeed(envelopes.slice(0, end), opened);
      const after = `${envelopes[end - 1]!.event._tag} (${end}), opened at ${opened}`;

      expect([after, view.session]).toEqual([after, record.session]);
      expect([after, settled(view.turns.map((entry) => entry.turn))]).toEqual([
        after,
        settled(record.turns),
      ]);
    }
});

test("the Host feed matches the Daemon for every event the Host stream carries", () => {
  const carried = envelopes.filter((e) => !sessionOnlyEventTypes.includes(e.event._tag));

  for (let end = 2; end <= carried.length; end++) {
    const record = daemon(carried.slice(0, end));
    const state = hostFeed(carried.slice(0, end));
    const after = carried[end - 1]!.event._tag;

    expect([after, state.sessions.get(id)!.session]).toEqual([after, record.session]);
  }

  expect(hostFeed(carried).workspaces.get(workspaceId)!).toEqual(
    carried.reduce(project, emptyModel).workspaces.get(workspaceId)!
  );
});

test("the Host feed previews the user's prompt, not a Harness Turn's", () => {
  const harness = turn(2, {
    prompt: "a task finished",
    trigger: TurnTrigger.cases.BackgroundTasksReported.make({ tasks: [] }),
  });

  const more = new EventEnvelope({
    sequence: Sequence.make(envelopes.length + 1),
    occurredAt: time(40),
    commandId: null,
    event: cases.TurnStarted.make({ turn: harness }),
  });

  expect(hostFeed([...envelopes, more]).sessions.get(id)?.lastTurnPreview).toBe("prompt 1");
});

test("a live Subagent report shares the Daemon's user Turn number on both feeds", () => {
  const report = TurnTrigger.cases.SubagentsReported.make({
    reports: [{ sessionId: SessionId.make("s-neon"), name: "neon", turnId: TurnId.make("tn") }],
  });

  const log = [
    ...envelopes.slice(0, 2),
    ...[turn(0), turn(1, { trigger: report }), turn(2)].map(
      (turn, i) =>
        new EventEnvelope({
          sequence: Sequence.make(i + 3),
          occurredAt: turn.startedAt,
          commandId: null,
          event: cases.TurnStarted.make({ turn }),
        })
    ),
  ];

  const prefixes = [3, 4, 5].map((end) => log.slice(0, end));

  expect(prefixes.map((events) => daemon(events).session.currentUserTurn?.number)).toEqual([
    1, 1, 2,
  ]);
  expect(
    prefixes.map((events) => hostFeed(events).sessions.get(id)?.session.currentUserTurn?.number)
  ).toEqual([1, 1, 2]);
  expect(sessionFeed(log, 2).turns.map(({ turn }) => turn.userTurnNumber)).toEqual([1, 1, 2]);
});
