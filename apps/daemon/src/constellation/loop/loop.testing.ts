/** A Loop's first Round as committed events, for tests that need it in a real store. */
import {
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
import { C, CID, LEAD, WS, ctx, draft, foldDecision } from "../../engine/constellation.testing.ts";
import { decideConstellation } from "../../engine/constellation.ts";
import type { ConstellationRecord } from "../../store/constellation.ts";

export const L = TaskId.make("L");

export const C1 = TaskId.make("C1");

const WORKER = SessionId.make("loop-worker");

/** Loop L over C1, planned, with C1's Round 1 Attempt accepted on a Claim carrying `receipts`. */
export const firstRound = (
  until: ExitCondition,
  receipts: ReadonlyArray<typeof CheckReceipt.Type> = []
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
        new TaskDefinition({
          id: L,
          title: "Loop",
          brief: "",
          kind: "task",
          loop: { until, cap: 3 },
        }),
        new TaskDefinition({ id: C1, title: "C1", brief: "Run", kind: "task", parent: L }),
      ].map((task) => PlanOperation.cases.Add.make({ task })),
    })
  );
  step(
    C.Dispatch.make({
      constellationId: CID,
      tasks: [{ taskId: C1, worker: WorkerPlacement.cases.Existing.make({ sessionId: WORKER }) }],
    }),
    ctx({ attempts: [attempt] })
  );

  const claimed = step(
    C.WorkerClaim.make({
      constellationId: CID,
      attemptId: attempt.id,
      claim: new Claim({
        branch: attempt.branch,
        head: "head",
        commits: ["head"],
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
      binding: { kind: "session", sessionId: WORKER },
      claimProbe: { dirtyPaths: [], branch: attempt.branch, head: "head" },
    })
  );

  const planned = events.length;

  return {
    record: step(
      C.Review.make({
        constellationId: CID,
        attemptId: attempt.id,
        revision: claimed.graph.attempts[0]!.revision,
        action: ReviewAction.cases.Accept.make({ mergedHead: "head", receipts: [] }),
      })
    ),
    events,
    /** How many of `events` precede the Accept that completes the Round. */
    planned,
  };
};
