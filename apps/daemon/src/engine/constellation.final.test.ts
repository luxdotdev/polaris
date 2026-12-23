import { expect, test } from "bun:test";
import {
  PlanOperation,
  ReviewAction,
  SessionId,
  SetConstellationStateAction,
  TaskDefinition,
  TaskId,
  WorkerPlacement,
} from "@polaris/protocol";
import { Predicate } from "effect";
import { decideConstellation } from "./constellation.ts";
import {
  A,
  B,
  C,
  CID,
  apply,
  claimed,
  ctx,
  dispatched,
  draft,
  foldDecision,
  planned,
  report,
  task,
} from "./constellation.testing.ts";
import { projectTask } from "../constellation/projections.ts";
import type { ConstellationRecord } from "../store/constellation.ts";

const F = TaskId.make("F");

const D = TaskId.make("D");

const final = (id = F) =>
  new TaskDefinition({ id, title: id, brief: `Wrap up ${id}`, kind: "task", final: true });

const codes = (decision: ReturnType<typeof decideConstellation>) =>
  decision.rejection?.findings.map((f) => f.code) ?? [];

const acceptCommand = (record: ConstellationRecord) => {
  const attempt = record.graph.attempts.at(-1)!;

  return C.Review.make({
    constellationId: CID,
    attemptId: attempt.id,
    revision: attempt.revision,
    action: ReviewAction.cases.Accept.make({ mergedHead: "head", receipts: [] }),
  });
};

/** Dispatch, claim and accept one Task on its own worker session. */
const done = (record: ConstellationRecord, id: TaskId) => {
  const worker = draft(id, `${id.toLowerCase()}1`, SessionId.make(`worker-${id}`));
  const inReview = claimed(dispatched(record, worker), report(`polaris/${id}`));

  return apply(inReview, acceptCommand(inReview));
};

const dispatchF = (record: ConstellationRecord) =>
  decideConstellation(
    record,
    C.Dispatch.make({
      constellationId: CID,
      tasks: [
        {
          taskId: F,
          worker: WorkerPlacement.cases.Existing.make({ sessionId: SessionId.make("worker-F") }),
        },
      ],
    }),
    ctx({ attempts: [draft(F, "f1", SessionId.make("worker-F"))] })
  );

const add = (record: ConstellationRecord, definition: TaskDefinition) =>
  decideConstellation(
    record,
    C.Plan.make({
      constellationId: CID,
      operations: [PlanOperation.cases.Add.make({ task: definition })],
    }),
    ctx()
  );

test("the final Task can't be dispatched while another Task is unaccepted, and the refusal names them", () => {
  const record = done(planned([task(A), task(B), final()]), A);
  const refused = dispatchF(record);

  expect(codes(refused)).toEqual(["E-FINAL-WAITING"]);
  expect(refused.rejection?.findings[0]?.message).toContain("while B is not accepted");
  expect(
    projectTask(
      record,
      record.graph.tasks.find((t) => t.id === F)!
    ).blockedBy
  ).toEqual([B]);
});

test("accepting the final Task completes the Constellation with set_state Complete's events", () => {
  let record = done(done(planned([task(A), task(B), final()]), A), B);

  expect(codes(dispatchF(record))).toEqual([]);
  record = claimed(
    apply(
      record,
      C.Dispatch.make({
        constellationId: CID,
        tasks: [
          {
            taskId: F,
            worker: WorkerPlacement.cases.Existing.make({ sessionId: SessionId.make("worker-F") }),
          },
        ],
      }),
      ctx({ attempts: [draft(F, "f1", SessionId.make("worker-F"))] })
    ),
    report("polaris/F")
  );

  const accepted = decideConstellation(record, acceptCommand(record), ctx());

  const byLead = decideConstellation(
    record,
    C.SetState.make({
      constellationId: CID,
      action: SetConstellationStateAction.cases.Complete.make({}),
    }),
    ctx()
  );

  const lifecycle = (d: typeof accepted) =>
    d.events.flatMap((e) => (Predicate.isTagged(e, "ConstellationStateChanged") ? [e.state] : []));

  expect(lifecycle(accepted)).toEqual(["completed"]);
  expect(lifecycle(accepted)).toEqual(lifecycle(byLead));
  expect(apply(record, acceptCommand(record)).graph.state).toBe("completed");
});

test("a Task added after the final Task was marked makes it wait for that Task too", () => {
  let record = done(done(planned([task(A), task(B), final()]), A), B);

  record = apply(
    record,
    C.Plan.make({
      constellationId: CID,
      operations: [PlanOperation.cases.Add.make({ task: task(D) })],
    })
  );

  expect(codes(dispatchF(record))).toEqual(["E-FINAL-WAITING"]);
  expect(
    projectTask(
      record,
      record.graph.tasks.find((t) => t.id === F)!
    ).blockedBy
  ).toEqual([D]);
});

test("a Task added while the final Task is in review stops its Accept", () => {
  let record = done(done(planned([task(A), task(B), final()]), A), B);
  record = claimed(
    apply(
      record,
      C.Dispatch.make({
        constellationId: CID,
        tasks: [
          {
            taskId: F,
            worker: WorkerPlacement.cases.Existing.make({ sessionId: SessionId.make("worker-F") }),
          },
        ],
      }),
      ctx({ attempts: [draft(F, "f1", SessionId.make("worker-F"))] })
    ),
    report("polaris/F")
  );
  record = apply(
    record,
    C.Plan.make({
      constellationId: CID,
      operations: [PlanOperation.cases.Add.make({ task: task(D) })],
    })
  );

  const refused = decideConstellation(record, acceptCommand(record), ctx());

  expect(codes(refused)).toEqual(["E-FINAL-WAITING"]);
  expect(refused.events).toEqual([]);
  const after = foldDecision(record, refused.events);
  expect(after.graph.state).toBe("running");
  expect(after.graph.attempts.at(-1)).toMatchObject({ taskId: F, state: "review" });
});

test("a second final Task is refused with a code naming the existing one, by Add or Edit", () => {
  const record = planned([task(A), task(B), final()]);
  const added = add(record, final(D));

  expect(codes(added)).toEqual(["E-FINAL-EXISTS"]);
  expect(added.rejection?.findings[0]?.message).toContain("F is already the final Task");

  const edited = decideConstellation(
    record,
    C.Plan.make({
      constellationId: CID,
      operations: [
        PlanOperation.cases.Edit.make({ taskId: A, revision: 0, task: { final: true } }),
      ],
    }),
    ctx()
  );

  expect(codes(edited)).toEqual(["E-FINAL-EXISTS"]);
  expect(edited.rejection?.findings[0]?.fix).toContain("edit F with final: false");
});

test("moving final to another Task in one batch is allowed", () => {
  const record = apply(
    planned([task(A), task(B), final()]),
    C.Plan.make({
      constellationId: CID,
      operations: [
        PlanOperation.cases.Edit.make({ taskId: F, revision: 0, task: { final: false } }),
        PlanOperation.cases.Edit.make({ taskId: B, revision: 0, task: { final: true } }),
      ],
    })
  );

  expect(record.graph.tasks.filter((t) => t.final).map((t) => t.id)).toEqual([B]);
});

test("nothing may depend on the final Task, and it sits at the top level", () => {
  const record = planned([task(A), final()]);

  expect(codes(add(record, task(D, [F])))).toContain("E-FINAL-DEPENDENT");
  expect(
    codes(
      add(
        planned([task(A), task(B)]),
        new TaskDefinition({ id: D, title: D, brief: "", kind: "task", final: true, parent: A })
      )
    )
  ).toContain("E-FINAL-PARENT");
});
