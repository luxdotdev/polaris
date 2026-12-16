/** A paired Sweeps review Task through the real Plan and Dispatch deciders, for tests. */
import {
  Attempt,
  Constellation,
  ConstellationSettings,
  type DomainEvent,
  PlanOperation,
  SessionId,
  TaskDefinition,
  TaskId,
  TaskSweep,
  WorkerPlacement,
} from "@polaris/protocol";
import { decideConstellation } from "../../engine/constellation.ts";
import {
  C,
  CID,
  HOST,
  LEAD,
  WS,
  ctx,
  draft,
  foldDecision,
  planned,
} from "../../engine/constellation.testing.ts";
import type { ConstellationRecord } from "../../store/constellation.ts";
import { attemptData, graphData } from "../data.ts";
import type { ConstellationRecords } from "./visibility.ts";

export const SR = TaskId.make("SR");

export const SR1 = TaskId.make("SR-1");

export const SR2 = TaskId.make("SR-2");

/** The session working SR-1, and the one working SR-2. */
export const ONE = SessionId.make("pair-one");

export const TWO = SessionId.make("pair-two");

export const CODEX_PAIR = { harness: "codex", model: "gpt-6-sol", daybreak: true };

export const CLAUDE_PAIR = { harness: "claude", model: "claude-mythos-5-2" };

export const review = (
  pairs: ReadonlyArray<{ harness: string; model: string; scope?: string }> = [
    CODEX_PAIR,
    CLAUDE_PAIR,
  ],
  kind: "task" | "gate" = "task"
) =>
  new TaskDefinition({
    id: SR,
    title: "Security review",
    kind,
    area: ["apps/api"],
    brief: "Look hardest at tenant isolation.",
    criteria: ["Every route under apps/api is covered"],
    sweep: TaskSweep.cases.Paired.make({ scope: "apps/api", pairs }),
  });

export const addTask = (definition: TaskDefinition) =>
  C.Plan.make({
    constellationId: CID,
    operations: [PlanOperation.cases.Add.make({ task: definition })],
  });

export const NEW = WorkerPlacement.cases.New.make({ hostId: HOST });

const dispatchBoth = (before: ConstellationRecord, one = ONE, two = TWO) => {
  const decision = decideConstellation(
    before,
    C.Dispatch.make({ constellationId: CID, tasks: [{ taskId: SR, worker: NEW }] }),
    ctx({ attempts: [draft(SR1, "w1", one), draft(SR2, "w2", two)] })
  );

  if (decision.rejection !== null) throw new Error(JSON.stringify(decision.rejection.findings));

  return decision.events;
};

/** The review Task planned, with `others` beside it, and both pairs dispatched: ONE on SR-1, TWO on SR-2. */
export const sweeping = (others: ReadonlyArray<TaskDefinition> = []): ConstellationRecord => {
  const before = planned([review(), ...others]);

  return foldDecision(before, dispatchBoth(before));
};

/** The same, as the events that did it, to commit into a store; `one` works SR-1 and `two` SR-2. */
export const sweepingEvents = (one = ONE, two = TWO): ReadonlyArray<DomainEvent> => {
  const plan = decideConstellation(
    undefined,
    C.Plan.make({
      constellationId: CID,
      start: {
        name: "Build",
        workspaceId: WS,
        leadSessionId: LEAD,
        settings: new ConstellationSettings({}),
      },
      operations: [PlanOperation.cases.Add.make({ task: review() })],
    }),
    ctx()
  );

  if (plan.rejection !== null) throw new Error(JSON.stringify(plan.rejection.findings));

  return [...plan.events, ...dispatchBoth(foldDecision(undefined, plan.events), one, two)];
};

export const graphsOf = (record: ConstellationRecord): ConstellationRecords =>
  new Map([[record.graph.id, record]]);

/** `record` with the latest Attempt of each of `tasks` accepted, as a merged Claim leaves it. */
export const withAccepted = (
  record: ConstellationRecord,
  tasks: ReadonlyArray<TaskId>
): ConstellationRecord => ({
  ...record,
  graph: new Constellation({
    ...graphData(record.graph),
    attempts: record.graph.attempts.map((attempt) =>
      tasks.includes(attempt.taskId)
        ? new Attempt({ ...attemptData(attempt), state: "accepted" })
        : attempt
    ),
  }),
});

/** `record` after `taskId`'s Attempt was lost and `session` took the Task over as `attemptId`. */
export const reassigned = (
  record: ConstellationRecord,
  taskId: TaskId,
  attemptId: string,
  session: SessionId
): ConstellationRecord => ({
  ...record,
  graph: new Constellation({
    ...graphData(record.graph),
    attempts: [
      ...record.graph.attempts.map((attempt) =>
        attempt.taskId === taskId
          ? new Attempt({ ...attemptData(attempt), state: "lost" })
          : attempt
      ),
      draft(taskId, attemptId, session),
    ],
  }),
});
