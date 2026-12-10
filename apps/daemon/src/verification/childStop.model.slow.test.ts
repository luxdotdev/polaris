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

  return advance(log, request);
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

const losses = [
  { type: "harness.exited", error: "subscription closed", at: AT },
  { type: "daemon.recover", cause: "restart", at: AT },
] satisfies SessionInput[];

const orders: Kind[][] = [
  ["turn", "worker", "command"],
  ["turn", "command", "worker"],
  ["worker", "turn", "command"],
  ["worker", "command", "turn"],
  ["command", "worker", "turn"],
  ["command", "turn", "worker"],
];

for (const order of orders) {
  test(`child Stop waits for ${order.join(" → ")}; loss at any earlier cut is not confirmation`, () => {
    let log = initial();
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
