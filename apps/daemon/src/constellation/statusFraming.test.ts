import { expect, test } from "bun:test";
import {
  Actor,
  AgentSession,
  Attempt,
  BackgroundTask,
  CheckReceipt,
  Claim,
  Constellation,
  ConstellationFinding,
  ConstellationId,
  ConstellationQuestion,
  CountSource,
  DomainEvent,
  EventEnvelope,
  ExitCondition,
  Inspection,
  LoopReading,
  MessageTarget,
  OpenQuestion,
  PersonId,
  ResourceLease,
  Sequence,
  SessionId,
  ShareId,
  Subagent,
  SubagentId,
  TaskDefinition,
  TaskId,
  TaskSweep,
  Turn,
  TurnId,
  VulnerabilityId,
  type SweepAgreement,
} from "@polaris/protocol";
import { Struct } from "effect";
import {
  A,
  AT,
  B,
  C,
  CID,
  HOST,
  apply,
  claimed,
  dispatched,
  draft,
  foldDecision,
  planned,
  report,
  task,
} from "../engine/constellation.testing.ts";
import { emptyResources, foldResources, WORKERS_RESOURCE } from "../resources/model.ts";
import type { ConstellationRecord } from "../store/constellation.ts";
import type { SessionRecord } from "../store/model.ts";
import { cleanupText } from "./cleanup/reports.ts";
import { session } from "./delivery/testing.ts";
import { newTurn } from "./delivery/turns.ts";
import { firstRound, L } from "./loop/loop.testing.ts";
import { graphResult } from "./service.ts";
import type { HostSlots } from "./slots.ts";
import { statusOutline, statusSince } from "./status.ts";

const marker = (field: string) => `[authored ${field}]`;

const text = (field: string) =>
  `${marker(field)}\n${marker(`${field} LF`)}\r${marker(`${field} CR`)}\u0085${marker(`${field} NEL`)}\u2028${marker(`${field} LS`)}`;

const after = "2026-10-01T00:01:00.000Z";

const until = "2026-10-01T00:30:00.000Z";

const SWEEP = TaskId.make("SWEEP");

const pair = TaskId.make("SWEEP-1");

const otherPair = TaskId.make("SWEEP-2");

const pairs = [
  { harness: "codex" as const, model: text("sweep model") },
  { harness: "claude" as const, model: "other-model" },
];

const agreement: SweepAgreement = {
  constellationId: CID,
  taskId: SWEEP,
  pairs: 2,
  partitioned: false,
  settled: true,
  sides: pairs.map((side, i) => ({
    ...side,
    worker: i === 0 ? pair : otherPair,
    sweeps: [],
    finished: true,
  })),
  foundByAll: 1,
  foundBySome: 0,
  foundPending: 0,
  severityDisagreements: 1,
  entries: [
    {
      vulnerabilityId: VulnerabilityId.make("V-1"),
      foundBy: [
        { worker: pair, severity: "high" },
        { worker: otherPair, severity: "medium" },
      ],
      missedBy: [],
      pending: [],
      found: "all",
      severityDisagreement: true,
    },
  ],
};

const loopDefinition = (id: TaskId, condition: ExitCondition) => [
  new TaskDefinition(Struct.assign(task(id), { loop: { until: condition, cap: 1 } })),
  new TaskDefinition(Struct.assign(task(TaskId.make(`${id}-1`)), { parent: id })),
];

const CMD = TaskId.make("CMD");

const COUNT = TaskId.make("COUNT");

const plan = () =>
  planned([
    new TaskDefinition(
      Struct.assign(task(), { title: text("task title"), group: text("task group") })
    ),
    task(B),
    ...loopDefinition(CMD, ExitCondition.cases.Command.make({ command: text("loop command") })),
    ...loopDefinition(
      COUNT,
      ExitCondition.cases.Count.make({
        of: CountSource.cases.OpenVulnerabilities.make({ severity: "high" }),
        atMost: 0,
      })
    ),
    new TaskDefinition(
      Struct.assign(task(SWEEP), {
        sweep: TaskSweep.cases.Paired.make({ pairs, scope: "src" }),
      })
    ),
  ]);

const proposal = new TaskDefinition({
  id: TaskId.make(text("proposal id")),
  kind: "task",
  title: text("proposal title"),
  brief: text("proposal brief"),
  group: text("proposal group"),
  parent: TaskId.make(text("proposal parent")),
  deps: [TaskId.make(text("proposal dependency"))],
  area: [text("proposal area")],
  criteria: [text("proposal criterion")],
});

const claim = new Claim(Struct.assign(report(), { summary: text("claim summary") }));

const recordedGraph = () => {
  const reviewed = claimed(dispatched(plan()), claim);
  const worker = draft(B, "b1", SessionId.make("background-worker"));
  const active = dispatched(reviewed, worker);

  const queued = apply(
    active,
    C.Message.make({
      constellationId: CID,
      target: MessageTarget.cases.Worker.make({ attemptId: worker.id }),
      text: text("pending message"),
    })
  );

  return {
    ...queued,
    graph: new Constellation(
      Struct.assign(queued.graph, {
        name: text("constellation name"),
        openQuestions: [
          new OpenQuestion({
            attemptId: worker.id,
            askedAt: AT,
            question: new ConstellationQuestion({
              id: "q1",
              text: text("question text"),
              to: "lead",
              blocking: true,
            }),
          }),
        ],
      })
    ),
    proposals: new Map([["p1", { by: worker.id, task: proposal }]]),
    waits: new Map([[worker.id, { on: text("worker wait"), at: AT, until }]]),
  };
};

const checked = (taskId: TaskId, reading: LoopReading, revision: number) =>
  DomainEvent.cases.LoopChecked.make({
    constellationId: CID,
    taskId,
    round: 1,
    at: AT,
    revision,
    reading,
    met: false,
    after: null,
    basis: { attempts: [], head: null },
    runId: null,
  });

const readLoops = (record: ConstellationRecord) => {
  const revision = record.graph.revision;

  return [
    checked(
      CMD,
      LoopReading.cases.Command.make({
        command: text("loop command"),
        exitCode: 1,
        summary: text("command reading"),
      }),
      revision + 1
    ),
    checked(
      COUNT,
      LoopReading.cases.Count.make({ count: null, summary: text("count reading") }),
      revision + 2
    ),
    DomainEvent.cases.LoopHandedUp.make({
      constellationId: CID,
      taskId: COUNT,
      round: 1,
      at: AT,
      revision: revision + 3,
      reason: text("loop hand-up"),
    }),
    DomainEvent.cases.ClaimHandedUp.make({
      constellationId: CID,
      attemptId: draft().id,
      attemptRevision: record.graph.attempts[0]!.revision + 1,
      revision: revision + 4,
      at: AT,
      reason: text("claim hand-up"),
    }),
    DomainEvent.cases.ClaimApproved.make({
      constellationId: CID,
      attemptId: draft().id,
      attemptRevision: record.graph.attempts[0]!.revision + 2,
      revision: revision + 5,
      by: "user",
      at: AT,
      actor: Actor.cases.Teammate.make({
        name: text("teammate name"),
        personId: PersonId.make("p1"),
        shareId: ShareId.make("share"),
      }),
    }),
  ];
};

const scheduler = (record: ConstellationRecord, withBackground: boolean): HostSlots => {
  const attempt = record.graph.attempts.at(-1)!;
  const worker = session(attempt.sessionId, "claude");
  const turn = newTurn(worker, "Brief", AT, `${attempt.id}:start`);

  const subagent = new Subagent({
    id: SubagentId.make("helper"),
    sessionId: worker.id,
    turnId: TurnId.make(turn.id),
    title: text("background session name"),
    parentItemId: null,
    agent: null,
    model: null,
    status: "working",
    startedAt: AT,
    endedAt: null,
  });

  const workerSession: SessionRecord = {
    session: new AgentSession(
      Struct.assign(worker, {
        backgroundTasks: withBackground
          ? [
              new BackgroundTask({
                id: "command",
                kind: "command",
                description: text("background command description"),
              }),
            ]
          : [],
      })
    ),
    titleLocked: false,
    pending: new Map(),
    subagents: new Map(withBackground ? [[subagent.id, subagent]] : []),
    turns: [new Turn(Struct.assign(turn, { status: "completed" as const, endedAt: after }))],
  };

  const other = dispatched();
  const otherId = ConstellationId.make("other");
  const holder = other.graph.attempts[0]!;

  return {
    hostId: HOST,
    sessions: new Map([[worker.id, workerSession]]),
    constellations: new Map([
      [CID, record],
      [
        otherId,
        {
          ...other,
          graph: new Constellation(
            Struct.assign(other.graph, {
              id: otherId,
              name: text("slot constellation name"),
            })
          ),
        },
      ],
    ]),
    resources: foldResources(emptyResources(), [
      {
        occurredAt: AT,
        event: DomainEvent.cases.ResourceLeased.make({
          lease: new ResourceLease({
            resource: WORKERS_RESOURCE,
            id: "other-lease",
            hostId: HOST,
            sessionId: holder.sessionId,
            command: [],
            processId: 0,
            acquiredAt: AT,
          }),
        }),
      },
    ]),
    agreements: [agreement],
    now: Date.parse(after),
  };
};

const envelopes = (events: ReadonlyArray<DomainEvent>) =>
  events.map(
    (event, i) =>
      new EventEnvelope({ event, sequence: Sequence.make(i + 1), occurredAt: AT, commandId: null })
  );

const finding = new ConstellationFinding({
  code: "E-FIXTURE",
  message: text("finding message"),
  fix: text("finding fix"),
});

const inspection = new Inspection({
  id: "inspection",
  sessionId: SessionId.make("inspector"),
  head: "head",
  accept: true,
  state: "approved",
  startedAt: AT,
  endedAt: after,
  reason: text("inspection verdict"),
  mergeRefusal: text("inspection merge refusal"),
});

const attemptRows = (record: ConstellationRecord) => {
  const [reviewed, worker] = record.graph.attempts;

  const withAttempts = (...attempts: Attempt[]) =>
    statusOutline({
      ...record,
      graph: new Constellation(Struct.assign(record.graph, { attempts })),
    });

  const old = new Attempt(
    Struct.assign(draft(A, "old"), {
      state: "rejected" as const,
      rejectionReason: text("review feedback"),
    })
  );

  const blocked = new Attempt(
    Struct.assign(worker!, {
      state: "blocked" as const,
      blockedReason: text("blocked reason"),
    })
  );

  const failed = new Attempt(
    Struct.assign(worker!, {
      state: "failed" as const,
      settleReason: text("settle reason"),
    })
  );

  const approved = new Attempt(
    Struct.assign(reviewed!, {
      branch: text("attempt branch"),
      acceptFindings: [finding],
      inspection,
    })
  );

  const lost = new Attempt(
    Struct.assign(reviewed!, {
      inspection: new Inspection(
        Struct.assign(inspection, { state: "lost" as const, reason: text("inspection ended") })
      ),
    })
  );

  return [withAttempts(old, approved, blocked), withAttempts(lost, failed)].join("\n");
};

const updateEvents = (record: ConstellationRecord) => [
  DomainEvent.cases.TaskDeclared.make({
    constellationId: CID,
    revision: 1,
    task: record.graph.tasks[0]!,
  }),
  DomainEvent.cases.TaskProposed.make({
    constellationId: CID,
    revision: 2,
    by: draft().id,
    proposalId: "p1",
    task: proposal,
  }),
  DomainEvent.cases.AttemptClaimed.make({
    constellationId: CID,
    revision: 3,
    attemptId: draft().id,
    attemptRevision: 1,
    claim,
  }),
];

const otherUpdates = (revision: number) => {
  const graph = { constellationId: CID };
  const attempt = { ...graph, attemptId: draft().id, attemptRevision: 1 };
  const events = DomainEvent.cases;

  return [
    events.LeadHandoverCancelled.make({
      ...graph,
      revision: ++revision,
      requestId: "handover",
      reason: text("handover cancelled"),
    }),
    events.LeadTargetChanged.make({
      ...graph,
      revision: ++revision,
      branch: text("lead branch"),
      leadCheckout: text("lead checkout"),
      unmerged: [],
    }),
    events.ProposalDeclined.make({
      ...graph,
      revision: ++revision,
      proposalId: "p1",
      reason: text("proposal decline"),
    }),
    events.AttemptProgressed.make({
      ...attempt,
      revision: ++revision,
      note: text("progress note"),
    }),
    events.AttemptBlocked.make({
      ...attempt,
      revision: ++revision,
      on: [],
      reason: text("blocked reason"),
      at: AT,
    }),
    events.AttemptRejected.make({
      ...attempt,
      revision: ++revision,
      reason: text("review feedback"),
    }),
    events.AttemptAccepted.make({
      ...attempt,
      revision: ++revision,
      mergedHead: "head",
      evidence: "asserted",
      receipts: [],
      findings: [finding],
    }),
    events.AttemptSettled.make({
      ...attempt,
      revision: ++revision,
      outcome: "failed",
      reason: text("settle reason"),
    }),
    events.InspectionRecorded.make({
      ...attempt,
      revision: ++revision,
      inspectionId: inspection.id,
      reason: text("inspection verdict"),
      verdict: "approve",
      route: "lead",
      at: AT,
    }),
    events.InspectionEnded.make({
      ...attempt,
      revision: ++revision,
      inspectionId: inspection.id,
      reason: text("inspection ended"),
      cause: "lost",
      at: AT,
    }),
    events.OperatorMessageSent.make({
      ...graph,
      revision: ++revision,
      id: "msg",
      target: MessageTarget.cases.Lead.make({}),
      authority: "conversation",
      text: text("pending message"),
    }),
    events.PeerMessage.make({
      ...graph,
      revision: ++revision,
      from: draft().id,
      to: draft().id,
      text: text("peer message"),
    }),
    events.LogbookNoted.make({
      ...graph,
      revision: ++revision,
      id: "note",
      taskId: A,
      attemptId: draft().id,
      author: "worker",
      text: text("logbook note"),
    }),
  ];
};

const failedChecks = () =>
  firstRound(ExitCondition.cases.Checks.make({}), [
    CheckReceipt.cases.Reported.make({
      label: text("failed check label"),
      text: "Failed",
      exitCode: 1,
    }),
  ]);

const rows = (output: string) => output.split(/[\r\n\u0085\u2028\u2029]/u);

const bareRows = (output: string) =>
  rows(output).filter((row) => row.trimStart().startsWith("[authored "));

test("status frames authored leaves without adding event rows or changing graph data", () => {
  const start = recordedGraph();
  const changes = readLoops(start);

  const events = [
    ...updateEvents(start),
    ...changes,
    ...otherUpdates(start.graph.revision + changes.length),
  ];

  const record = foldDecision(start, changes);
  const graphBefore = JSON.stringify(record.graph);
  const host = scheduler(record, false);
  const background = scheduler(record, true);
  const check = failedChecks();
  const outline = statusOutline(record, host.sessions, host);
  const since = statusSince(record, envelopes(events), 0, host.sessions, host);
  const readings = check.events.filter(DomainEvent.guards.LoopChecked);

  const outputs = {
    outline,
    since,
    attempts: attemptRows(record),
    background: statusOutline(record, background.sessions, background),
    checkOutline: statusOutline(check.record),
    checkSince: statusSince(check.record, envelopes(readings), 0),
    cleanup: cleanupText([
      { taskId: L, worktree: text("cleanup path"), removed: false, reason: text("cleanup reason") },
    ]),
  };

  const fields = [
    ["constellation name", "outline", "since"],
    ["task title", "outline", "since"],
    ["task group", "outline"],
    ["proposal id", "outline", "since"],
    ["proposal title", "outline", "since"],
    ["proposal brief", "outline"],
    ["proposal group", "outline"],
    ["proposal parent", "outline"],
    ["proposal dependency", "outline"],
    ["proposal area", "outline"],
    ["proposal criterion", "outline"],
    ["claim summary", "outline", "since"],
    ["claim hand-up", "outline"],
    ["teammate name", "outline"],
    ["loop command", "outline"],
    ["command reading", "outline", "since"],
    ["count reading", "outline", "since"],
    ["failed check label", "checkOutline", "checkSince"],
    ["loop hand-up", "outline"],
    ["question text", "outline"],
    ["pending message", "outline", "since"],
    ["attempt branch", "attempts"],
    ["blocked reason", "attempts", "since"],
    ["settle reason", "attempts", "since"],
    ["review feedback", "attempts", "since"],
    ["finding message", "attempts", "since"],
    ["finding fix", "attempts", "since"],
    ["inspection verdict", "attempts", "since"],
    ["inspection merge refusal", "attempts"],
    ["inspection ended", "attempts", "since"],
    ["handover cancelled", "since"],
    ["lead branch", "since"],
    ["lead checkout", "since"],
    ["proposal decline", "since"],
    ["progress note", "since"],
    ["peer message", "since"],
    ["logbook note", "since"],
    ["worker wait", "outline", "since", "background"],
    ["background session name", "background"],
    ["background command description", "background"],
    ["slot constellation name", "outline", "since"],
    ["sweep model", "outline"],
    ["cleanup path", "cleanup"],
    ["cleanup reason", "cleanup"],
  ] as const satisfies ReadonlyArray<readonly [string, ...Array<keyof typeof outputs>]>;

  const missing = fields.flatMap(([field, ...views]) =>
    views
      .filter((view) => !outputs[view].includes(marker(field)))
      .map((view) => `${view}: ${field}`)
  );

  expect(missing).toEqual([]);
  expect(
    Object.entries(outputs).flatMap(([view, output]) =>
      bareRows(output).map((row) => `${view}: ${row}`)
    )
  ).toEqual([]);
  expect(rows(outline).find((row) => row.includes("Severity disagreements"))).toContain(
    marker("sweep model")
  );
  expect(rows(since)).toHaveLength(events.length + 6);
  expect(rows(outputs.checkSince)).toHaveLength(readings.length + 4);

  const result = graphResult(record, null, true);

  expect(JSON.stringify(result.constellation)).toBe(graphBefore);
  expect(result.proposals[0]?.task.brief).toBe(text("proposal brief"));
});
