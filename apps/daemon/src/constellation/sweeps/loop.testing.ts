/** Paired Sweeps under a Loop, through the real deciders, for tests (ENG-1089). */
import {
  Attempt,
  AttemptCause,
  CheckReceipt,
  type ConstellationCommand,
  ConstellationSettings,
  type DomainEvent,
  ExitCondition,
  PlanOperation,
  ReviewAction,
  TaskDefinition,
  TaskId,
  TaskSweep,
} from "@polaris/protocol";
import {
  A,
  C,
  CID,
  LEAD,
  WS,
  ctx,
  draft,
  foldDecision,
  report,
  task,
} from "../../engine/constellation.testing.ts";
import { decideConstellation } from "../../engine/constellation.ts";
import type { ConstellationRecord } from "../../store/constellation.ts";
import { attemptData, taskData } from "../data.ts";
import { acceptOf, claimOf, dispatchOf } from "../loop/loop.testing.ts";
import { CLAUDE_PAIR, CODEX_PAIR, NEW, ONE, SR, SR1, SR2, TWO } from "./testing.ts";

export const L = TaskId.make("L");

/** The check SR-2's Round 1 Claim reports failed. */
export const FAILED = "tenant isolation";

const tasks = [
  new TaskDefinition({
    id: L,
    title: "Sweep until clean",
    brief: "",
    kind: "task",
    loop: { until: ExitCondition.cases.Checks.make({}), cap: 3 },
  }),
  new TaskDefinition({
    id: SR,
    title: "Security review",
    brief: "Cover every route.",
    kind: "task",
    parent: L,
    sweep: TaskSweep.cases.Paired.make({ scope: "apps/api", pairs: [CODEX_PAIR, CLAUDE_PAIR] }),
  }),
];

/**
 * Loop L over the review Task SR. Round 1: both pairs accepted, SR-2's Claim with a failed
 * check, so L read it and began Round 2, where ONE works SR-1 again and TWO SR-2.
 */
export const loopedReview = (through = 2, reviewed?: { readonly head: string }, reuse = false) => {
  const events: Array<DomainEvent> = [];
  let record: ConstellationRecord | undefined;

  const step = (command: ConstellationCommand, context = ctx()) => {
    const decision = decideConstellation(record, command, context);

    if (decision.rejection !== null) throw new Error(JSON.stringify(decision.rejection.findings));
    events.push(...decision.events);
    record = foldDecision(record, decision.events);

    return record;
  };

  const dispatch = (one: ReturnType<typeof draft>, two: ReturnType<typeof draft>) =>
    step(
      C.Dispatch.make({ constellationId: CID, tasks: [{ taskId: SR, worker: NEW }] }),
      ctx({ attempts: [one, two] })
    );

  let one = draft(SR1, "w1", ONE);
  let two = draft(SR2, "w2", TWO);

  step(
    C.Plan.make({
      constellationId: CID,
      start: {
        name: "Build",
        workspaceId: WS,
        leadSessionId: LEAD,
        settings: new ConstellationSettings({}),
      },
      operations: (reviewed === undefined
        ? tasks
        : [task(A), new TaskDefinition({ ...taskData(tasks[0]!), deps: [A] }), tasks[1]!]
      ).map((task) => PlanOperation.cases.Add.make({ task })),
    })
  );

  if (reviewed !== undefined) {
    const change = draft(A, "reviewed-change");
    step(...dispatchOf(change));

    const claimed = step(
      C.WorkerClaim.make({
        constellationId: CID,
        attemptId: change.id,
        claim: report(change.branch, reviewed.head),
      }),
      ctx({
        binding: { kind: "session", sessionId: change.sessionId },
        claimProbe: { dirtyPaths: [], branch: change.branch, head: reviewed.head },
      })
    );

    step(
      C.Review.make({
        constellationId: CID,
        attemptId: change.id,
        revision: claimed.graph.attempts.find((attempt) => attempt.id === change.id)!.revision,
        action: ReviewAction.cases.Accept.make({ mergedHead: reviewed.head, receipts: [] }),
      })
    );
  }

  let current = dispatch(one, two);
  const firstDispatch = events.length;

  for (let round = 2; round <= through; round++) {
    for (const attempt of [one, two]) {
      const failed = CheckReceipt.cases.Reported.make({ label: FAILED, text: FAILED, exitCode: 1 });
      const claimed = step(...claimOf(attempt, attempt === two ? [failed] : []));

      step(...acceptOf(attempt, claimed.graph.attempts.find((a) => a.id === attempt.id)!.revision));
    }

    const next = (previous: Attempt, label: string) => {
      const attempt = draft(
        previous.taskId,
        label,
        previous.sessionId,
        AttemptCause.cases.Followup.make({ ref: previous.id })
      );

      return reuse
        ? new Attempt({ ...attemptData(attempt), worktree: previous.worktree })
        : attempt;
    };

    one = next(one, `w${round * 2 - 1}`);
    two = next(two, `w${round * 2}`);
    current = dispatch(one, two);
  }

  return { record: current, events, firstDispatch };
};
