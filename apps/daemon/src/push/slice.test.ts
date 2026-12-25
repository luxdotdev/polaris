import { expect, test } from "bun:test";
import {
  AgentSession,
  ApprovalRequest,
  ApprovalDecision,
  ConstellationId,
  ConstellationSummary,
  DomainEvent,
  HostId,
  HostStreamItem,
  RequestId,
  Sequence,
  SessionId,
  SessionSummary,
  TurnId,
  TurnItem,
} from "@polaris/protocol";
import { Schema } from "effect";
import {
  approval,
  approvalRequested,
  CHILD_ID,
  childApproval,
  childApprovalRequested,
  childQuestion,
  childQuestionRequested,
  commandApproval,
  event,
  questionHandedToUser,
  SESSION_ID,
  session,
} from "./push.testing.ts";
import { emptySlice, opensNeed, renderSlice, sliceItem } from "./slice.ts";

const host = { hostId: "host-1", hostName: "studio" };

const STARTED = "2026-10-27T11:00:00.000Z";

const encoded = Schema.encodeSync(AgentSession)(session);

const sessionWith = (fields: Partial<typeof encoded>) =>
  Schema.decodeSync(AgentSession)({ ...encoded, ...fields });

const reviewer = sessionWith({ id: "s-review", origin: "reviewer" });

const snapshotWith = (
  approvals: ReadonlyArray<ApprovalRequest> = [commandApproval("r0")],
  constellations: ReadonlyArray<ConstellationSummary> = []
) =>
  HostStreamItem.cases.Snapshot.make({
    sequence: Sequence.make(1),
    workspaces: [],
    worktrees: [],
    constellations,
    sessions: [
      new SessionSummary({
        session: sessionWith({ currentUserTurn: { turnId: "t1", number: 1, startedAt: STARTED } }),
        pendingApprovals: approvals,
        lastTurnPreview: null,
        subagents: [],
      }),
      new SessionSummary({
        session: reviewer,
        pendingApprovals: [],
        lastTurnPreview: null,
        subagents: [],
      }),
    ],
  });

const item = (turnItem: TurnItem, sessionId = SESSION_ID) =>
  event(
    DomainEvent.cases.TurnItemCompleted.make({
      sessionId,
      turnId: TurnId.make("t1"),
      item: turnItem,
      subagentId: null,
    })
  );

const command = (text: string) =>
  TurnItem.cases.CommandExecution.make({
    id: text,
    startedAt: null,
    command: text,
    cwd: "/repo",
    output: "",
    exitCode: 0,
    status: "completed",
  });

const fold = (items: ReadonlyArray<HostStreamItem>) => items.reduce(sliceItem, emptySlice);

test("a working session counts from its user Turn's start; the Daemon's own sessions don't count", () => {
  const slice = renderSlice(fold([snapshotWith()]), host);

  expect([slice.working, slice.since]).toEqual([1, Date.parse(STARTED) / 1000]);
  expect(slice.need).toMatchObject({ requestId: "r0", session: session.title, kind: "approval" });
});

test("the newest tool step shows, not reasoning or another session's", () => {
  const state = fold([
    snapshotWith(),
    item(command("bun test")),
    item(TurnItem.cases.Reasoning.make({ id: "r", text: "hmm", startedAt: null, endedAt: null })),
    item(command("rm -rf /"), reviewer.id),
  ]);

  expect(renderSlice(state, host).step).toMatchObject({ line: "bun test", session: session.title });
});

test("the oldest open request shows while it is open, and a new one counts as opening a Needs You", () => {
  const before = fold([snapshotWith()]);
  const after = sliceItem(before, approvalRequested("r1", "question"));

  expect(opensNeed(new Set(before.needs.keys()), after)).toBe(true);
  expect(renderSlice(after, host)).toMatchObject({ needs: 2, need: { requestId: "r0" } });

  const resolved = sliceItem(
    after,
    event(
      DomainEvent.cases.ApprovalWithdrawn.make({
        sessionId: SESSION_ID,
        requestId: RequestId.make("r0"),
        withdrawnBy: "harness",
        reason: "ended",
      })
    )
  );

  expect(renderSlice(resolved, host)).toMatchObject({
    needs: 1,
    need: { requestId: "r1", kind: "question" },
  });
});

test("a live child Approval shows its parent and carries the child decision target", () => {
  const state = fold([snapshotWith([]), childApprovalRequested("r1")]);

  expect(renderSlice(state, host)).toMatchObject({
    needs: 1,
    need: { session: session.title, harness: "Claude Code", sessionId: CHILD_ID, requestId: "r1" },
  });
});

test.each(["snapshot", "live"])("colliding Approval IDs stay separate (%s)", (source) => {
  const before = fold([snapshotWith()]);

  const after =
    source === "live"
      ? sliceItem(before, childApprovalRequested("r0"))
      : fold([snapshotWith([approval("r0"), childApproval("r0")])]);

  expect(opensNeed(new Set(before.needs.keys()), after)).toBe(true);
  expect(renderSlice(after, host).needs).toBe(2);

  const withdrawn = sliceItem(
    after,
    event(
      DomainEvent.cases.ApprovalWithdrawn.make({
        sessionId: SESSION_ID,
        requestId: RequestId.make("r0"),
        withdrawnBy: "harness",
        reason: "ended",
      })
    )
  );

  expect(renderSlice(withdrawn, host)).toMatchObject({
    needs: 1,
    need: {
      session: session.title,
      sessionId: CHILD_ID,
      requestId: "r0",
      line: "cd /repo && bun test",
    },
  });
});

test("stripping an own cd makes the command app-only; an unchanged command keeps inline actions", () => {
  const run = (title: string, commandText?: string) =>
    renderSlice(
      fold([snapshotWith([approval("r0", "command", title, SESSION_ID, null, commandText)])]),
      host
    ).need;

  expect(run("cd /repo/ && bun run backfill --dry-run=false")).toMatchObject({
    line: "bun run backfill --dry-run=false",
    kind: "question",
  });
  expect(run("Test it", "cd /elsewhere && bun test")).toMatchObject({
    line: "cd /elsewhere && bun test",
    kind: "approval",
  });
});

test("a middle-cut Subagent command offers only the in-app answer", () => {
  const title = `bun run backfill ${"--table=orders ".repeat(8)}--dry-run`;
  const request = approval("r1", "command", title, CHILD_ID, null, title);
  const { need } = renderSlice(fold([snapshotWith([request])]), host);

  expect(need).toMatchObject({ sessionId: CHILD_ID, session: session.title, kind: "question" });
  expect(need?.line).toStartWith("bun run backfill");
  expect(need?.line).toContain("…");
  expect(need?.line).toEndWith("--dry-run");
});

test("a session stops counting when its Turn ends", () => {
  const ended = sliceItem(
    fold([snapshotWith()]),
    event(
      DomainEvent.cases.SessionStateChanged.make({
        sessionId: SESSION_ID,
        state: "idle",
        reason: null,
      })
    )
  );

  expect(renderSlice(ended, host)).toMatchObject({ working: 0, since: null });
});

test("a step and a need name their session's Harness; the newest working sessions bring their celestials", () => {
  const started = (id: string, harness: string, celestial: string, minute: number) =>
    new SessionSummary({
      session: sessionWith({
        id,
        harness,
        celestial,
        currentUserTurn: {
          turnId: `t-${id}`,
          number: 1,
          startedAt: `2026-10-27T11:0${minute}:00.000Z`,
        },
      }),
      pendingApprovals: [],
      lastTurnPreview: null,
      subagents: [],
    });

  const snapshot = HostStreamItem.cases.Snapshot.make({
    ...snapshotWith(),
    sessions: [
      ...snapshotWith().sessions,
      started("s-b", "codex", "twin-ring", 1),
      started("s-c", "opencode", "storm", 2),
      started("s-d", "claude", "giant", 3),
    ],
  });

  const slice = renderSlice(fold([snapshot, item(command("bun test"))]), host);

  expect(slice.need?.harness).toBe("Claude Code");
  expect(slice.step?.harness).toBe("Claude Code");
  expect(slice.celestials).toEqual(["claude/giant", "opencode/storm", "codex/twin-ring"]);
});

test.each([
  [
    "an attach (P9-10)",
    { profileAttach: { pid: 42, command: "node app", runtime: "node", seconds: 5 } },
  ],
  [
    "a Grant asked each time (ENG-1793)",
    {
      kind: "grant",
      grant: {
        kind: "schedule",
        action: "schedules.cancel",
        targetSessionId: null,
        rememberable: false,
      },
    },
  ],
])("the Live Activity opens the app for %s instead of offering Always here", (_case, extra) => {
  const request = Schema.decodeUnknownSync(ApprovalRequest)({
    ...Schema.encodeSync(ApprovalRequest)(approval("once")),
    ...extra,
  });

  const state = fold([
    snapshotWith(),
    event(
      DomainEvent.cases.ApprovalResolved.make({
        sessionId: SESSION_ID,
        requestId: RequestId.make("r0"),
        decision: ApprovalDecision.cases.Deny.make({ reason: null }),
        resolvedBy: "test",
      })
    ),
    event(DomainEvent.cases.ApprovalRequested.make({ request })),
  ]);

  expect(renderSlice(state, host).need?.kind).toBe("question");
});

const graph = new ConstellationSummary({
  id: ConstellationId.make("graph"),
  hostId: HostId.make(host.hostId),
  workspaceId: session.workspaceId,
  leadSessionId: session.id,
  navigatorSessionId: SessionId.make("nav"),
  navigatorEnabled: true,
  name: "Launch",
  state: "running",
  createdAt: STARTED,
});

test.each(["snapshot", "live"])(
  "a Subagent question still alerts under a quiet Lead (%s)",
  (source) => {
    const lead = approval("lead-q", "question");

    const state =
      source === "snapshot"
        ? fold([snapshotWith([lead, childQuestion("child-q")], [graph])])
        : fold([snapshotWith([lead], [graph]), childQuestionRequested("child-q")]);

    expect(opensNeed(new Set(), state)).toBe(true);
    expect(renderSlice(state, host)).toMatchObject({
      needs: 1,
      need: {
        session: session.title,
        sessionId: CHILD_ID,
        requestId: "child-q",
        kind: "question",
        line: "Which branch?",
      },
    });
  }
);

test("Live Activity shows a navigated Lead's question once it is handed to the user", () => {
  const quiet = fold([snapshotWith([approval("q", "question")], [graph])]);
  const handed = sliceItem(quiet, questionHandedToUser("q"));

  expect(renderSlice(quiet, host).needs).toBe(0);
  expect(renderSlice(handed, host)).toMatchObject({ needs: 1, need: { requestId: "q" } });
});

test("Live Activity skips the navigated Lead's question alert but keeps its approval", () => {
  const attached = fold([snapshotWith([approval("q", "question")], [graph])]);
  const pending = sliceItem(attached, approvalRequested("approval"));

  const released = sliceItem(
    attached,
    event(
      DomainEvent.cases.NavigatorReleased.make({
        constellationId: graph.id,
        revision: 2,
        sessionId: SessionId.make("nav"),
        reason: "canceled",
      })
    )
  );

  expect(renderSlice(attached, host).needs).toBe(0);
  expect(opensNeed(new Set(), attached)).toBe(false);
  expect(renderSlice(pending, host).need?.requestId).toBe("approval");
  expect(opensNeed(new Set(), pending)).toBe(true);
  expect(renderSlice(released, host).need?.requestId).toBe("q");
  expect(opensNeed(new Set(), released)).toBe(true);
});

test.each([
  ["bun test", "approval"],
  ["bun test ".repeat(10), "question"],
] as const)(
  "a takeover uses the command, with answers only if whole (V-542): %s",
  (detail, kind) => {
    const request = Schema.decodeUnknownSync(ApprovalRequest)({
      ...Schema.encodeSync(ApprovalRequest)(approval("r0")),
      title: "Run the tests",
      kind: "command",
      detail,
      commandText: detail,
    });

    const slice = renderSlice(fold([snapshotWith([request])]), host);

    expect(slice.need?.kind).toBe(kind);
    expect(slice.need?.line).toStartWith("bun test");

    if (kind === "approval") expect(slice.need?.line).toBe(detail);
  }
);
