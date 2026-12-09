/**
 * A 120-Task Constellation for Mission Control's Lead row, preview and drill-in (P, V and the
 * final gate): six groups, a Loop in Round 2 of 3, Gates, and three workers that need the user.
 */
import {
  ApprovalRequest,
  Attempt,
  AttemptId,
  ConstellationNotification,
  ConstellationQuestion,
  CountSource,
  ExitCondition,
  Loop,
  LoopReading,
  LoopRound,
  NotificationItem,
  RequestId,
  Task,
  TaskId,
  TurnId,
} from "@polaris/protocol";
import type { SessionEntry } from "../../../store/hostModel.ts";
import { merged, startedRecord } from "../../constellation/model/fold.ts";
import type { ConstellationRecord } from "../../constellation/model/index.ts";
import {
  attempt,
  b1Claim,
  constellationOf,
  LEAD,
  task,
  worker,
} from "../../constellation/preview/graph.ts";
import { session } from "../../constellation/preview/sessions.ts";

export const FIXTURE_HOST = "local";

export const FIXTURE_NAME = "Mission Control at scale";

/** The Task asking the user a question, the one handed up, and the one waiting on an approval. */
export const ASKING = "C1";

export const HANDED = "C2";

export const APPROVING = "D1";

export const LOOP_TASK = "L1";

export const LOOP_GROUP = "S · Security sweep";

type Kind = "done" | "working" | "review" | "blocked" | "waiting" | "ask" | "handed" | "approval";

type Mix = ReadonlyArray<readonly [Kind, number]>;

/** Six groups of plain Tasks, each in declaration order. */
const GROUPS: ReadonlyArray<readonly [letter: string, name: string, mix: Mix]> = [
  ["A", "A · Events and store", [["done", 20]]],
  [
    "B",
    "B · Engine decider",
    [
      ["done", 16],
      ["working", 4],
    ],
  ],
  [
    "C",
    "C · Tool surface",
    [
      ["ask", 1],
      ["handed", 1],
      ["review", 2],
      ["working", 6],
      ["waiting", 6],
    ],
  ],
  [
    "D",
    "D · Daemon transport",
    [
      ["approval", 1],
      ["blocked", 2],
      ["working", 7],
      ["done", 4],
      ["waiting", 6],
    ],
  ],
  [
    "E",
    "E · Desktop tab",
    [
      ["review", 2],
      ["working", 4],
      ["waiting", 10],
    ],
  ],
  ["F", "F · Spec and model tests", [["done", 11]]],
];

const TITLES = [
  "Token revocation on archive",
  "Status as a readable outline",
  "Findings with stable codes",
  "Outbox relay",
  "Bundle transfer",
  "Resume across restarts",
  "Lease bench and smoke",
  "Relay retries with backoff",
];

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

interface Cell {
  readonly id: string;
  readonly group: string;
  readonly kind: Kind;
  readonly n: number;
}

const cells: ReadonlyArray<Cell> = GROUPS.flatMap(([letter, group, mix]) =>
  mix
    .flatMap(([kind, count]) => Array.from({ length: count }, () => kind))
    .map((kind, i) => ({ id: `${letter}${i + 1}`, group, kind, n: i + 1 }))
);

const titleOf = (cell: Cell) =>
  cell.id === ASKING
    ? "Revoke tokens on archive"
    : `${TITLES[(cell.n + cell.group.charCodeAt(0)) % TITLES.length] ?? cell.id} ${cell.id}`;

const LIVE_ATTEMPT: Partial<Record<Kind, Attempt["state"]>> = {
  done: "accepted",
  working: "working",
  ask: "working",
  approval: "working",
  review: "review",
  handed: "review",
  blocked: "blocked",
};

const BLOCKED = { on: [APPROVING], reason: "Needs the bench numbers" };

const attemptOf = (cell: Cell): ReadonlyArray<Attempt> => {
  const state = LIVE_ATTEMPT[cell.kind];

  if (state === undefined) return [];
  const minutes = 20 + cell.n * 3;

  const spec = {
    taskId: cell.id,
    state,
    minutes,
    mergedHead: state === "accepted" ? "abc1234" : null,
    evidence: state === "accepted" ? ("verified" as const) : null,
    claim: state === "review" ? b1Claim : null,
  };

  const base = state === "blocked" ? attempt({ ...spec, blocked: BLOCKED }) : attempt(spec);

  return [
    cell.kind === "handed"
      ? new Attempt(merged(base, { handedUpAt: ago(6), handedUpReason: "Touches the wire format" }))
      : base,
  ];
};

const VULNERABILITIES = ExitCondition.cases.Count.make({
  of: CountSource.cases.OpenVulnerabilities.make({ severity: "medium" }),
  atMost: 0,
});

/** A Task inside a Loop, in one Round or (without `round`) in every Round. */
export const loopTask = (spec: Parameters<typeof task>[0] & { readonly round?: number }) =>
  new Task(merged(task(spec), { loop: null, round: spec.round ?? null }));

/** A Task that is a Loop until no open vulnerability ≥ Medium is left. */
export const loopOwner = (spec: Parameters<typeof task>[0]) =>
  new Task(merged(task(spec), { loop: { until: VULNERABILITIES, cap: 3 }, round: null }));

/** L1 and its children: sweeps every Round, fixes in Rounds 1 and 2, the re-check waiting. */
const loopTasks = [
  loopOwner({ id: LOOP_TASK, title: "Security sweep", group: LOOP_GROUP }),
  loopTask({ id: "S1", title: "Sweep sign-in and sessions", group: LOOP_GROUP, parent: LOOP_TASK }),
  loopTask({ id: "S2", title: "Sweep uploads", group: LOOP_GROUP, parent: LOOP_TASK }),
  ...["X1", "X2", "X3"].map((id) =>
    loopTask({ id, title: `Fix ${id}`, group: LOOP_GROUP, parent: LOOP_TASK, round: 1 })
  ),
  ...["X4", "X5"].map((id) =>
    loopTask({ id, title: `Fix ${id}`, group: LOOP_GROUP, parent: LOOP_TASK, round: 2 })
  ),
  loopTask({
    id: "R1",
    title: "Re-check open vulnerabilities",
    group: LOOP_GROUP,
    parent: LOOP_TASK,
  }),
];

/** An Attempt made in a Loop's Round. */
export const inRound = (taskId: string, state: Attempt["state"], round: number, n = round) =>
  new Attempt(merged(attempt({ taskId, state, minutes: 200 - round * 40, n }), { round }));

const loopAttempts = [
  ...["S1", "S2", "X1", "X2", "X3", "R1"].map((id) => inRound(id, "accepted", 1)),
  inRound("S1", "accepted", 2),
  inRound("S2", "accepted", 2),
  inRound("X4", "working", 2, 1),
  inRound("X5", "working", 2, 1),
];

const reading = LoopReading.cases.Count.make({
  count: 3,
  breakdown: [
    { severity: "critical", count: 0 },
    { severity: "high", count: 1 },
    { severity: "medium", count: 2 },
    { severity: "low", count: 4 },
  ],
  summary: null,
});

const loop = new Loop({
  taskId: TaskId.make(LOOP_TASK),
  until: VULNERABILITIES,
  cap: 3,
  round: 2,
  status: "running",
  rounds: [
    new LoopRound({
      round: 1,
      startedAt: ago(200),
      reading,
      met: false,
      checkedAt: ago(130),
      after: TaskId.make("R1"),
    }),
    new LoopRound({
      round: 2,
      startedAt: ago(120),
      reading: null,
      met: null,
      checkedAt: null,
      after: null,
    }),
  ],
  endedBy: null,
  endedReason: null,
  handedUpAt: null,
  handedUpReason: null,
});

/** Two Gates and six ungrouped Tasks, the last of them final. */
const looseTasks = [
  task({ id: "G1", title: "Transport merged", kind: "gate", deps: ["D20"] }),
  task({ id: "G2", title: "Desktop merged", kind: "gate", deps: ["E16"] }),
  ...[1, 2, 3, 4, 5].map((n) => task({ id: `Z${n}`, title: `Follow-up ${n}`, deps: ["G1"] })),
  task({ id: "Z6", title: "Ship it", final: true }),
];

const question = new ConstellationNotification({
  id: "n-c1",
  item: NotificationItem.cases.Question.make({
    attemptId: AttemptId.make(`att-${ASKING}-1`),
    question: new ConstellationQuestion({
      id: "q-c1",
      to: "user",
      text: "Revoke on archive or on Attempt end?",
      blocking: true,
    }),
  }),
  queuedAt: ago(4),
});

/** What a test adds to the graph: later Attempts win their Task; `loops` replaces the Loop. */
export interface FixtureExtra {
  readonly tasks?: ReadonlyArray<Task>;
  readonly attempts?: ReadonlyArray<Attempt>;
  readonly loops?: ReadonlyArray<Loop>;
}

/** The 120-Task graph: 103 plain Tasks, nine in the Loop, two Gates and six ungrouped. */
export const fixtureRecord = (extra: FixtureExtra = {}): ConstellationRecord =>
  startedRecord(
    constellationOf({
      name: FIXTURE_NAME,
      tasks: [
        ...cells.map((cell) => task({ id: cell.id, title: titleOf(cell), group: cell.group })),
        ...loopTasks,
        ...looseTasks,
        ...(extra.tasks ?? []),
      ],
      attempts: [...cells.flatMap(attemptOf), ...loopAttempts, ...(extra.attempts ?? [])],
      loops: [...(extra.loops ?? [loop])],
      pendingNotifications: [question],
    }),
    500
  );

/** The fixture's Loop with fields replaced (status, hand-up, Round). */
export const fixtureLoop = (patch: Partial<Loop>): Loop => new Loop(merged(loop, patch));

export const entry = (
  s: ReturnType<typeof session>,
  approvals: ReadonlyArray<ApprovalRequest> = []
): SessionEntry => ({
  session: s,
  pendingApprovals: approvals,
  lastTurnPreview: null,
  subagents: [],
});

/** An approval waiting in a session: a command by default, or a Secret Request. */
export const approvalIn = (
  sessionId: ApprovalRequest["sessionId"],
  kind: ApprovalRequest["kind"] = "command"
) =>
  new ApprovalRequest({
    id: RequestId.make(`r-${sessionId}`),
    sessionId,
    turnId: TurnId.make(`t-${sessionId}`),
    kind,
    title: "Run bun run bench",
    detail: null,
    options: [],
    openedAt: ago(2),
  });

const approval = approvalIn(worker(APPROVING));

/** The Lead's Host's sessions: the Lead, and D1's worker waiting on an approval. */
export const fixtureSessions = (): ReadonlyMap<string, SessionEntry> =>
  new Map([
    [LEAD, entry(session(LEAD, { harness: "claude", model: "opus", title: "Scale lead" }))],
    [worker(APPROVING), entry(session(worker(APPROVING), { title: APPROVING }), [approval])],
  ]);
