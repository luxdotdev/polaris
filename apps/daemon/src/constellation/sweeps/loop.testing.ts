/** Paired Sweeps under a Loop, through the real deciders, for tests (ENG-1089). */
import {
  AttemptCause,
  CheckReceipt,
  type ConstellationCommand,
  ConstellationSettings,
  type DomainEvent,
  ExitCondition,
  PlanOperation,
  TaskDefinition,
  TaskId,
  TaskSweep,
} from "@polaris/protocol";
import { C, CID, LEAD, WS, ctx, draft, foldDecision } from "../../engine/constellation.testing.ts";
import { decideConstellation } from "../../engine/constellation.ts";
import type { ConstellationRecord } from "../../store/constellation.ts";
import { acceptOf, claimOf } from "../loop/loop.testing.ts";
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
export const loopedReview = (through = 2) => {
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
      operations: tasks.map((task) => PlanOperation.cases.Add.make({ task })),
    })
  );
  let current = dispatch(one, two);
  const firstDispatch = events.length;

  for (let round = 2; round <= through; round++) {
    for (const attempt of [one, two]) {
      const failed = CheckReceipt.cases.Reported.make({ label: FAILED, text: FAILED, exitCode: 1 });
      const claimed = step(...claimOf(attempt, attempt === two ? [failed] : []));

      step(...acceptOf(attempt, claimed.graph.attempts.find((a) => a.id === attempt.id)!.revision));
    }

    one = draft(SR1, `w${round * 2 - 1}`, ONE, AttemptCause.cases.Followup.make({ ref: one.id }));
    two = draft(SR2, `w${round * 2}`, TWO, AttemptCause.cases.Followup.make({ ref: two.id }));
    current = dispatch(one, two);
  }

  return { record: current, events, firstDispatch };
};
