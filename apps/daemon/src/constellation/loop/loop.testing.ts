/** A Loop's first Round as committed events, for tests that need it in a real store. */
import {
  Attempt,
  CheckReceipt,
  Claim,
  type ConstellationCommand,
  type DomainEvent,
  type ExitCondition,
  PlanOperation,
  ReviewAction,
  SessionId,
  TaskDefinition,
  TaskId,
  WorkerPlacement,
} from "@polaris/protocol";
import {
  C,
  CID,
  LEAD,
  WS,
  ctx,
  draft,
  foldDecision,
  task,
} from "../../engine/constellation.testing.ts";
import { decideConstellation } from "../../engine/constellation.ts";
import type { ConstellationRecord } from "../../store/constellation.ts";
import { attemptData, taskData } from "../data.ts";

export const L = TaskId.make("L");

export const C1 = TaskId.make("C1");

const WORKER = SessionId.make("loop-worker");

/** The Lead maps a fix Task under the Loop, into its current Round. */
export const F = TaskId.make("F1");

export const mapFix = C.Plan.make({
  constellationId: CID,
  operations: [
    PlanOperation.cases.Add.make({
      task: new TaskDefinition({ id: F, title: "F1", brief: "Fix", kind: "task", parent: L }),
    }),
  ],
});

type Drafted = ReturnType<typeof draft>;

export const dispatchOf = (attempt: Drafted) =>
  [
    C.Dispatch.make({
      constellationId: CID,
      tasks: [
        {
          taskId: attempt.taskId,
          worker: WorkerPlacement.cases.Existing.make({ sessionId: attempt.sessionId }),
        },
      ],
    }),
    ctx({ attempts: [attempt] }),
  ] as const;

export const claimOf = (
  attempt: Drafted,
  receipts: ReadonlyArray<typeof CheckReceipt.Type> = [],
  head = "head"
) =>
  [
    C.WorkerClaim.make({
      constellationId: CID,
      attemptId: attempt.id,
      claim: new Claim({
        branch: attempt.branch,
        head,
        commits: [head],
        receipts: [...receipts],
        notDone: [],
        followups: [],
        questions: [],
        outsideArea: [],
        decisions: [],
        summary: "Done.",
      }),
    }),
    ctx({
      binding: { kind: "session", sessionId: attempt.sessionId },
      claimProbe: { dirtyPaths: [], branch: attempt.branch, head },
    }),
  ] as const;

export const acceptOf = (attempt: Drafted, revision: number, head = "head") =>
  [
    C.Review.make({
      constellationId: CID,
      attemptId: attempt.id,
      revision,
      action: ReviewAction.cases.Accept.make({ mergedHead: head, receipts: [] }),
    }),
    ctx(),
  ] as const;

/** Loop L over C1, planned, with C1's Round 1 Attempt accepted on a Claim carrying `receipts`. */
export const firstRound = (
  until: ExitCondition,
  receipts: ReadonlyArray<typeof CheckReceipt.Type> = [],
  reviews: ReadonlyArray<{
    readonly taskId: TaskId;
    readonly base: string;
    readonly head: string;
    readonly deps?: ReadonlyArray<TaskId>;
    /** Accepted before the Loop, but not one of its dependencies. */
    readonly upstream?: boolean;
    readonly parent?: TaskId;
  }> = [],
  parents: { readonly tasks: ReadonlyArray<TaskDefinition>; readonly ofLoop?: TaskId } = {
    tasks: [],
  }
) => {
  const events: Array<DomainEvent> = [];
  let record: ConstellationRecord | undefined;

  const step = (command: ConstellationCommand, context = ctx()) => {
    const decision = decideConstellation(record, command, context);

    if (decision.rejection !== null) throw new Error(JSON.stringify(decision.rejection.findings));
    events.push(...decision.events);
    record = foldDecision(record, decision.events);

    return record;
  };

  const attempt = draft(C1, "loop-a1", WORKER);

  step(
    C.Plan.make({
      constellationId: CID,
      start: { name: "Build", workspaceId: WS, leadSessionId: LEAD },
      operations: [
        ...parents.tasks,
        ...reviews.map(
          ({ taskId, deps = [], parent = null }) =>
            new TaskDefinition({ ...taskData(task(taskId, [...deps])), parent })
        ),
        new TaskDefinition({
          id: L,
          title: "Loop",
          brief: "",
          kind: "task",
          parent: parents.ofLoop ?? null,
          deps: reviews.flatMap(({ taskId, upstream }) => (upstream === true ? [] : [taskId])),
          loop: { until, cap: 3 },
        }),
        new TaskDefinition({ id: C1, title: "C1", brief: "Run", kind: "task", parent: L }),
      ].map((task) => PlanOperation.cases.Add.make({ task })),
    })
  );

  for (const { taskId, base, head } of reviews) {
    const id = `reviewed-${taskId}`;
    const change = new Attempt({ ...attemptData(draft(taskId, id, SessionId.make(id))), base });

    step(...dispatchOf(change));
    const claimed = step(...claimOf(change, [], head));

    step(...acceptOf(change, claimed.graph.attempts.at(-1)!.revision, head));
  }

  step(...dispatchOf(attempt));

  const claimed = step(...claimOf(attempt, receipts));
  const planned = events.length;

  return {
    record: step(...acceptOf(attempt, claimed.graph.attempts.at(-1)!.revision)),
    events,
    /** How many of `events` precede the Accept that completes the Round. */
    planned,
  };
};
