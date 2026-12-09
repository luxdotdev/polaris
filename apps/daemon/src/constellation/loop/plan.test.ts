import { expect, test } from "bun:test";
import {
  Attempt,
  AttemptCause,
  CheckReceipt,
  DomainEvent,
  ExitCondition,
  PlanOperation,
  Task,
  TaskDefinition,
  TaskId,
} from "@polaris/protocol";
import { Struct } from "effect";
import { decideConstellation } from "../../engine/constellation.ts";
import {
  A,
  apply,
  B,
  C,
  CID,
  ctx,
  dispatched,
  draft,
  foldDecision,
  planned,
  task,
} from "../../engine/constellation.testing.ts";
import { attemptData, declaredTaskData } from "../data.ts";
import { acceptOf, C1, claimOf, dispatchOf, firstRound, L } from "./loop.testing.ts";
import { loopOf } from "./model.ts";

const until = ExitCondition.cases.Checks.make({});

const plan = (operations: ReadonlyArray<typeof PlanOperation.Type>) =>
  C.Plan.make({ constellationId: CID, operations });

const addDestination = PlanOperation.cases.Add.make({
  task: new TaskDefinition({
    id: B,
    title: "Destination",
    brief: "",
    kind: "task",
    loop: { until, cap: 3 },
  }),
});

const destinationLoop = plan([
  addDestination,
  PlanOperation.cases.Add.make({
    task: new TaskDefinition({
      id: TaskId.make("B1"),
      title: "Child",
      brief: "",
      kind: "task",
      parent: B,
    }),
  }),
]);

const withoutDispatchStamp = (event: DomainEvent) =>
  DomainEvent.guards.AttemptStarted(event)
    ? DomainEvent.cases.AttemptStarted.make({
        ...event,
        attempt: new Attempt(Struct.omit(attemptData(event.attempt), ["dispatchedInLoop"])),
      })
    : event;

const roundTwo = (legacy = false) => {
  const { record } = firstRound(until, [
    CheckReceipt.cases.Reported.make({ label: "lint", text: "Needs work", exitCode: 1 }),
  ]);

  const prior = record.graph.attempts.findLast((attempt) => attempt.taskId === C1)!;
  const add = decideConstellation(record, destinationLoop, ctx());

  expect(add.rejection).toBeNull();

  const ready = foldDecision(record, add.events);

  const worker = draft(
    C1,
    "loop-a2",
    prior.sessionId,
    AttemptCause.cases.Followup.make({ ref: prior.id })
  );

  const started = decideConstellation(ready, ...dispatchOf(worker));

  expect(started.rejection).toBeNull();

  const running = foldDecision(
    ready,
    legacy ? started.events.map(withoutDispatchStamp) : started.events
  );

  expect(loopOf(running.graph, B)?.round).toBe(1);
  expect(running.graph.attempts.find(({ id }) => id === worker.id)?.round).toBe(2);

  return { running, worker };
};

const moveAndCancel = (parent: TaskId | null) =>
  plan([
    PlanOperation.cases.Edit.make({ taskId: C1, revision: 0, task: { parent } }),
    PlanOperation.cases.Cancel.make({ taskId: L, revision: 0 }),
  ]);

test.each([
  { destination: B, label: "another Loop" },
  { destination: null, label: "the root" },
])(
  "a Plan cannot move a Round 2 Attempt to $label and cancel its source Loop",
  ({ destination }) => {
    const { running } = roundTwo();
    const decision = decideConstellation(running, moveAndCancel(destination), ctx());

    const findings = decision.rejection?.findings ?? [];

    expect(findings.map(({ code }) => code)).toEqual(["E-LOOP-MOVE"]);
    expect(findings[0]?.message).toContain("Loop L, Round 2");
    expect(findings[0]?.fix).toContain("Keep C1 in Loop L");
    expect(decision.events).toHaveLength(0);
  }
);

test.each([
  { declared: false, label: "a Loop declared in the same Plan" },
  { declared: true, label: "an unstarted Loop" },
])("a Plan cannot move an active Attempt from outside into $label", ({ declared }) => {
  const running = dispatched(planned([task(A)]));
  const ready = declared ? apply(running, destinationLoop) : running;
  const move = PlanOperation.cases.Edit.make({ taskId: A, revision: 0, task: { parent: B } });

  const decision = decideConstellation(
    ready,
    plan(declared ? [move] : [addDestination, move]),
    ctx()
  );

  const findings = decision.rejection?.findings ?? [];

  expect(findings.map(({ code }) => code)).toEqual(["E-LOOP-MOVE"]);
  expect(findings[0]?.message).toContain("dispatched outside a Loop");
  expect(findings[0]?.fix).toContain("Keep A outside any Loop");
  expect(decision.events).toHaveLength(0);
});

test("a legacy acceptance recovers both fields from dispatch, even after a historical move", () => {
  const { running, worker } = roundTwo(true);
  const child = running.graph.tasks.find(({ id }) => id === worker.taskId)!;
  const { revision } = running.graph;

  const moved = foldDecision(running, [
    DomainEvent.cases.TaskEdited.make({
      constellationId: CID,
      revision: revision + 1,
      task: new Task({
        ...declaredTaskData(child),
        revision: child.revision + 1,
        parent: B,
        canceled: false,
      }),
    }),
    DomainEvent.cases.TaskCanceled.make({
      constellationId: CID,
      revision: revision + 2,
      taskId: L,
      taskRevision: 1,
    }),
  ]);

  const claim = decideConstellation(moved, ...claimOf(worker));

  expect(claim.rejection).toBeNull();

  const review = foldDecision(moved, claim.events);
  const claimed = review.graph.attempts.find(({ id }) => id === worker.id)!;
  const accept = decideConstellation(review, ...acceptOf(worker, claimed.revision));

  expect(accept.rejection).toBeNull();

  const event = accept.events.find(DomainEvent.guards.AttemptAccepted)!;
  const legacy = DomainEvent.cases.AttemptAccepted.make(Struct.omit(event, ["acceptedInLoop"]));
  const replayed = foldDecision(review, [legacy]);
  const membership = { taskId: L, round: 2 };

  expect(event.acceptedInLoop).toEqual(membership);
  expect(replayed.graph.attempts.find(({ id }) => id === worker.id)?.acceptedInLoop).toEqual(
    membership
  );
});
