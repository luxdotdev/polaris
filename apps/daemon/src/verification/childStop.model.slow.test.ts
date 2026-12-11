/** All orders of the native confirmations in `child-stop.qnt`, with disconnect/restart at every cut. */
import { expect, test } from "bun:test";
import {
  AgentSession,
  Command,
  CommandId,
  DomainEvent,
  SessionId,
  Subagent,
  SubagentId,
  TurnId,
  TurnTrigger,
  WorkspaceId,
} from "@polaris/protocol";
import { Effect } from "effect";
import { childStopPending } from "../engine/session.childStop.ts";
import { AT, BACKGROUND_COMMAND, newTurn, SESSION } from "../engine/session.testing.ts";
import { decideSession, type SessionInput } from "../engine/session.ts";
import { requireChildStopsConfirmed } from "../engine/workspaceRemoval.ts";
import { emptyModel, foldSession, workingTurn } from "../store/model.ts";
import { queueOf } from "../store/queuedTurns.ts";

const workspace = WorkspaceId.make("w");

const parent = SessionId.make("parent");

const first = newTurn("first", 0);

const queued = newTurn("queued", 1);

const session = new AgentSession({
  id: SESSION,
  workspaceId: workspace,
  harness: "codex",
  title: "child",
  cwd: "/w",
  worktreeId: null,
  state: "starting",
  permissionMode: "supervised",
  model: null,
  effort: null,
  parentSessionId: null,
  forkedFromTurnId: null,
  harnessCursor: null,
  turnCount: 0,
  contextUsage: null,
  lastError: null,
  subagent: {
    parentSessionId: parent,
    parentTurnId: TurnId.make("parent-turn"),
    name: "child",
    background: true,
  },
  createdAt: AT,
  updatedAt: AT,
});

const worker = new Subagent({
  id: SubagentId.make("worker"),
  sessionId: SESSION,
  turnId: first.id,
  parentItemId: null,
  title: "Native helper",
  agent: null,
  model: null,
  status: "working",
  startedAt: AT,
  endedAt: null,
});

const reports = {
  turn: {
    type: "harness.turnEnded",
    turnId: first.id,
    status: "completed",
    checkpoint: null,
    error: null,
    at: AT,
  },
  worker: {
    type: "harness.subagentEnded",
    subagentId: worker.id,
    report: null,
    status: "interrupted",
    at: AT,
  },
  command: { type: "harness.backgroundTasksChanged", tasks: [] },
} satisfies Record<string, SessionInput>;

type Kind = keyof typeof reports;

// Replay the committed events from scratch, not an XState snapshot or a live Harness's roster.
const replay = (log: ReadonlyArray<DomainEvent>) => foldSession(SESSION, undefined, log, AT)!;

const advance = (log: ReadonlyArray<DomainEvent>, input: SessionInput) => [
  ...log,
  ...decideSession(replay(log), input).events,
];

const request = { type: "child.stopRequested", at: AT } satisfies SessionInput;

const resume = { type: "queue.resume", barred: [], at: AT } satisfies SessionInput;

const initial = () => {
  let log = [...decideSession(undefined, { type: "session.start", session, turn: first }).events];

  for (const input of [
    { type: "harness.opened" },
    { type: "harness.subagentStarted", subagent: worker },
    { type: "harness.backgroundTasksChanged", tasks: [BACKGROUND_COMMAND] },
    { type: "turn.send", turn: queued, queueRequested: true },
  ] satisfies SessionInput[])
    log = advance(log, input);

  return log;
};

const destructive = [
  Command.cases.ArchiveSession.make({ sessionId: parent, deleteMergedBranch: false }),
  Command.cases.RemoveWorkspace.make({ workspaceId: workspace }),
];

const checkAdmission = (log: ReadonlyArray<DomainEvent>, pending: boolean) => {
  const record = replay(log);
  expect(childStopPending(record)).toBe(pending);
  const model = { ...emptyModel, sessions: new Map([[SESSION, record]]) };

  for (const command of destructive) {
    const guard = requireChildStopsConfirmed(model, command, CommandId.make("c"), true);
    expect(Effect.runSync(Effect.isSuccess(guard))).toBe(!pending);
  }

  if (!pending) return;
  expect(decideSession(record, resume).rejection).not.toBeNull();
  expect(
    decideSession(record, { type: "turn.send", turn: newTurn("new", 2) }).rejection
  ).not.toBeNull();

  expect(
    decideSession(record, {
      type: "turn.send",
      turn: newTurn("explicit-queue", 3),
      queueRequested: true,
    }).rejection
  ).not.toBeNull();
  expect(
    decideSession(record, { type: "turn.steer", canSteer: true, takesAttachments: true }).rejection
  ).not.toBeNull();

  const native = decideSession(record, {
    type: "harness.turnStarted",
    turnId: TurnId.make("native"),
    prompt: "",
    at: AT,
    trigger: TurnTrigger.cases.BackgroundTasksReported.make({ tasks: [] }),
  });

  expect(native.events.some(DomainEvent.guards.TurnStarted)).toBe(false);
  expect(native.effects).toContain("interruptNativeTurn");
};

const disconnect = { type: "harness.exited", error: "subscription closed", at: AT } as const;

const peerRecovery = {
  type: "daemon.recover",
  cause: "restart",
  stoppedFor: "harness-restart",
  at: AT,
} as const;

const losses = [
  disconnect,
  { type: "daemon.recover", cause: "restart", at: AT },
  peerRecovery,
] satisfies SessionInput[];

const orders: Kind[][] = [
  ["turn", "worker", "command"],
  ["turn", "command", "worker"],
  ["worker", "turn", "command"],
  ["worker", "command", "turn"],
  ["command", "worker", "turn"],
  ["command", "turn", "worker"],
];

for (const loss of losses) {
  test(`${"stoppedFor" in loss ? loss.stoppedFor : loss.type} before Stop preflight fences exactly the work without a native end report`, () => {
    for (const remaining of ["turn", "worker", "command", null] as const) {
      let log = initial();

      if (remaining !== "turn") log = advance(log, { ...reports.turn, status: "interrupted" });

      if (remaining !== "worker") log = advance(log, reports.worker);

      if (remaining !== "command") log = advance(log, reports.command);

      const lost = advance(log, loss);
      checkAdmission(lost, remaining !== null);
      checkAdmission(advance(lost, request), remaining !== null);
    }
  });
}

test("an unattended Stop without a delivery witness cannot discard live child work", () => {
  const requested = advance(initial(), { type: "turn.interrupt", force: false, at: AT });
  const lost = advance(requested, { type: "turn.interruptUnattended", at: AT });
  expect(replay(lost).session.subagent?.stopPending).toBe(true);
  expect(workingTurn(replay(lost))?.id).toBe(first.id);
  expect(replay(lost).subagents.has(worker.id)).toBe(true);
  checkAdmission(lost, true);
});

test("a peer on the confirmed stopped Harness owner releases its Stop fence on replay", () => {
  const pending = advance(initial(), request);
  checkAdmission(advance(pending, peerRecovery), true);
  checkAdmission(advance(pending, { ...peerRecovery, ownerStopped: true }), false);
});

test.each(["before", "after"] as const)(
  "a dedicated owner detached %s preflight must exit before Archive or queue resume",
  (cut) => {
    const paused = advance(initial(), { ...reports.turn, status: "interrupted" });
    const lost = advance(cut === "before" ? paused : advance(paused, request), disconnect);
    checkAdmission(lost, true);
    const pending = cut === "before" ? advance(lost, request) : lost;
    expect(queueOf(replay(pending)).map(({ id }) => id)).toEqual([queued.id]);
    checkAdmission(pending, true);

    const exited = advance(pending, { type: "child.ownerExited" });
    checkAdmission(exited, false);
    expect(workingTurn(replay(exited))).toBeUndefined();
    expect(workingTurn(replay(advance(exited, resume)))?.id).toBe(queued.id);
  }
);

for (const order of orders) {
  test(`child Stop waits for ${order.join(" → ")}; loss at any earlier cut is not confirmation`, () => {
    let log = advance(initial(), request);
    expect(workingTurn(replay(log))?.interruptRequestedAt).toBe(AT);
    const withoutAttachment = replay(advance(log, { type: "turn.interruptUnattended", at: AT }));
    expect(workingTurn(withoutAttachment)?.id).toBe(first.id);
    expect(withoutAttachment.subagents.has(worker.id)).toBe(true);
    expect(withoutAttachment.session.backgroundTasks).toEqual([BACKGROUND_COMMAND]);

    expect(decideSession(replay(log), request).events).toEqual([]);

    for (const kind of order) {
      checkAdmission(log, true);

      for (const loss of losses) checkAdmission(advance(log, loss), true);
      log = advance(log, reports[kind]);
      expect(replay(log).turns.map(({ id }) => id)).toEqual([first.id]);
    }

    checkAdmission(log, false);
    expect(queueOf(replay(log)).map(({ id }) => id)).toEqual([queued.id]);
    expect(workingTurn(replay(advance(log, resume)))?.id).toBe(queued.id);
  });
}
