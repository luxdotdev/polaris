import { expect, test } from "bun:test";
import {
  AgentSession,
  ApprovalRequest,
  ConstellationId,
  ConstellationSummary,
  DomainEvent,
  EventEnvelope,
  HostId,
  HostStreamItem,
  RequestId,
  Sequence,
  sessionNeedsYou,
  SessionId,
  SessionSummary,
  TurnId,
  withWorkspace,
  Workspace,
  WorkspaceId,
} from "@polaris/protocol";
import { applyHostItem, emptyHostState, hostView } from "./hostView.ts";

const session = (
  id: string,
  state: AgentSession["state"],
  updatedAt: string,
  worker: AgentSession["worker"] = null
) =>
  new AgentSession({
    id: SessionId.make(id),
    workspaceId: WorkspaceId.make("w1"),
    harness: "claude",
    title: id,
    cwd: "/repo",
    worktreeId: null,
    state,
    permissionMode: "supervised",
    model: null,
    effort: null,
    parentSessionId: null,
    forkedFromTurnId: null,
    harnessCursor: null,
    turnCount: 1,
    contextUsage: null,
    lastError: null,
    worker,
    createdAt: updatedAt,
    updatedAt,
  });

const summary = (s: AgentSession) =>
  new SessionSummary({ session: s, pendingApprovals: [], lastTurnPreview: null, subagents: [] });

const host = { hostId: "h1", hostName: "Mac" };

const start = [
  HostStreamItem.cases.Snapshot.make({
    sequence: Sequence.make(5),
    workspaces: [],
    worktrees: [],
    sessions: [
      summary(session("old", "archived", "2026-10-01T00:00:00.000Z")),
      summary(session("live", "idle", "2026-10-02T00:00:00.000Z")),
      summary(session("newer", "archived", "2026-10-03T00:00:00.000Z")),
    ],
  }),
  HostStreamItem.cases.Synchronized.make({ sequence: Sequence.make(5) }),
];

const archive = HostStreamItem.cases.Event.make({
  envelope: new EventEnvelope({
    sequence: Sequence.make(6),
    occurredAt: "2026-10-04T00:00:00.000Z",
    commandId: null,
    event: DomainEvent.cases.SessionStateChanged.make({
      sessionId: SessionId.make("live"),
      state: "archived",
      reason: null,
    }),
  }),
});

const viewOf = (items: ReadonlyArray<HostStreamItem>) =>
  hostView(items.reduce(applyHostItem, emptyHostState), host, true);

test("archived sessions are kept apart from the others, newest first", () => {
  const view = viewOf(start);

  expect(view.sessions.map((entry) => String(entry.session.id))).toEqual(["live"]);
  expect(view.archived.map((entry) => String(entry.session.id))).toEqual(["newer", "old"]);
});

test("a session archived live moves from sessions to archived", () => {
  const view = viewOf([...start, archive]);

  expect(view.sessions).toEqual([]);
  expect(view.archived.map((entry) => String(entry.session.id))).toEqual(["live", "newer", "old"]);
});

test("a removed Workspace takes its sessions, archived ones included", () => {
  const removed = HostStreamItem.cases.Event.make({
    envelope: new EventEnvelope({
      sequence: Sequence.make(6),
      occurredAt: "2026-10-04T00:00:00.000Z",
      commandId: null,
      event: DomainEvent.cases.WorkspaceRemoved.make({ workspaceId: WorkspaceId.make("w1") }),
    }),
  });

  const view = viewOf([...start, removed]);

  expect(view.sessions).toEqual([]);
  expect(view.archived).toEqual([]);
});

test("a Constellation worker is left out unless it needs you; its approvals stay", () => {
  const worker = (id: string, state: AgentSession["state"]) =>
    session(id, state, "2026-10-05T00:00:00.000Z", {
      constellationId: ConstellationId.make("c1"),
    });

  const request = new ApprovalRequest({
    id: RequestId.make("r1"),
    sessionId: SessionId.make("asking"),
    turnId: TurnId.make("t1"),
    kind: "command",
    title: "Run bun test",
    detail: null,
    options: [],
    openedAt: "2026-10-05T00:00:00.000Z",
  });

  const view = viewOf([
    HostStreamItem.cases.Snapshot.make({
      sequence: Sequence.make(5),
      workspaces: [],
      worktrees: [],
      sessions: [
        summary(session("mine", "idle", "2026-10-02T00:00:00.000Z")),
        summary(worker("working", "working")),
        summary(worker("done", "archived")),
        new SessionSummary({
          session: worker("asking", "needs-you"),
          pendingApprovals: [request],
          lastTurnPreview: null,
          subagents: [],
        }),
      ],
    }),
  ]);

  expect([
    view.sessions.map((entry) => String(entry.session.id)),
    view.archived.map((entry) => String(entry.session.id)),
    view.approvals.map((approval) => String(approval.id)),
  ]).toEqual([["asking", "mine"], [], ["r1"]]);
});

test("Extensions see the Lead's true Session State without a question alert until release", () => {
  const at = "2026-12-08T00:00:00.000Z";
  const lead = session("lead", "needs-you", at);
  const nav = SessionId.make("nav");

  const graph = new ConstellationSummary({
    id: ConstellationId.make("graph"),
    workspaceId: lead.workspaceId,
    hostId: HostId.make("h1"),
    leadSessionId: lead.id,
    navigatorSessionId: nav,
    navigatorEnabled: true,
    name: "Launch",
    state: "running",
    createdAt: at,
  });

  const request = (kind: "command" | "question") =>
    new ApprovalRequest({
      id: RequestId.make(kind),
      sessionId: lead.id,
      turnId: TurnId.make("t1"),
      kind,
      title: "Choose a base",
      detail: null,
      options: [],
      openedAt: at,
    });

  const snapshot = HostStreamItem.cases.Snapshot.make({
    sequence: Sequence.make(1),
    workspaces: [],
    worktrees: [],
    constellations: [graph],
    sessions: [
      new SessionSummary({
        session: lead,
        pendingApprovals: [request("question")],
        lastTurnPreview: null,
        subagents: [],
      }),
    ],
  });

  const item = (event: DomainEvent) =>
    HostStreamItem.cases.Event.make({
      envelope: new EventEnvelope({
        sequence: Sequence.make(2),
        occurredAt: at,
        commandId: null,
        event,
      }),
    });

  const [entry] = viewOf([snapshot]).sessions;

  if (entry === undefined) throw new Error("Filtering alerts must not hide the Lead");

  expect(entry.session.state).toBe("needs-you");
  expect(entry.pendingApprovals.map((r) => String(r.id))).toEqual(["question"]);
  expect(sessionNeedsYou(entry)).toBe(false);
  expect(viewOf([snapshot]).approvals).toEqual([]);

  const withApproval = item(
    DomainEvent.cases.ApprovalRequested.make({ request: request("command") })
  );

  const release = item(
    DomainEvent.cases.NavigatorReleased.make({
      constellationId: graph.id,
      revision: 2,
      sessionId: nav,
      reason: "canceled",
    })
  );

  expect(viewOf([snapshot, withApproval]).approvals.map((r) => String(r.id))).toEqual(["command"]);
  expect(viewOf([snapshot, release]).approvals.map((r) => String(r.id))).toEqual(["question"]);
});

test("a Host's pinned Workspaces come in the user's order, a move followed live (ENG-1755)", () => {
  const workspace = (id: string) =>
    new Workspace({
      id: WorkspaceId.make(id),
      path: `/code/${id}`,
      name: id,
      isGitRepo: true,
      worktreeRoot: `/code/${id}.worktrees`,
      hidden: false,
      registeredAt: "2026-10-01T00:00:00.000Z",
    });

  const placed = (id: string, position: number, hidden = false) =>
    withWorkspace(workspace(id), { position, hidden });

  const listed = HostStreamItem.cases.Snapshot.make({
    sequence: Sequence.make(5),
    workspaces: [workspace("new"), placed("b", 2), placed("off", 1, true), placed("a", 0)],
    worktrees: [],
    sessions: [],
  });

  const moved = HostStreamItem.cases.Event.make({
    envelope: new EventEnvelope({
      sequence: Sequence.make(6),
      occurredAt: "2026-10-04T00:00:00.000Z",
      commandId: null,
      event: DomainEvent.cases.WorkspaceUpdated.make({ workspace: placed("a", 3) }),
    }),
  });

  const names = (items: ReadonlyArray<HostStreamItem>) =>
    viewOf(items).workspaces.map((w) => String(w.id));

  expect(names([listed])).toEqual(["a", "b", "new"]);
  expect(names([listed, moved])).toEqual(["b", "a", "new"]);
});
