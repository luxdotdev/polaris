import { describe, expect, test } from "bun:test";
import {
  AttemptId,
  LoopAction,
  type ConstellationCommand,
  Constellation,
  PlanOperation,
  ReviewAction,
  SetConstellationStateAction,
  MessageTarget,
  AnswerAction,
  SessionId,
  TaskId,
  WorkerPlacement,
} from "@polaris/protocol";
import { decideConstellation } from "../../engine/constellation.ts";
import type { ConstellationBinding } from "../../engine/constellation.inputs.ts";
import { A, C, CID, LEAD, ctx, draft, task } from "../../engine/constellation.testing.ts";
import type { ConstellationRecord } from "../../store/constellation.ts";
import { graphData } from "../data.ts";
import { L, loopedReview } from "./loop.testing.ts";
import { NEW, ONE, SR, SR1, SR2, sweeping, TWO, withAccepted } from "./testing.ts";

const W1 = AttemptId.make("w1");

const W2 = AttemptId.make("w2");

/** SR's pairs running, with A beside it; `lead` holds the Lead seat. */
const ledBy = (lead: SessionId): ConstellationRecord => {
  const record = sweeping([task(A)]);

  return {
    ...record,
    graph: new Constellation({ ...graphData(record.graph), leadSessionId: lead }),
  };
};

const as = (sessionId: SessionId): ConstellationBinding => ({ kind: "session", sessionId });

const decide = (record: ConstellationRecord, command: ConstellationCommand, binding = as(ONE)) =>
  decideConstellation(
    record,
    command,
    ctx({ binding, attempts: [draft(A, "wa", SessionId.make("a-worker"))] })
  );

const revisionOf = (record: ConstellationRecord, attemptId: AttemptId) =>
  record.graph.attempts.find((attempt) => attempt.id === attemptId)!.revision;

const stop = (record: ConstellationRecord, revision = revisionOf(record, W2)) =>
  C.Review.make({
    constellationId: CID,
    attemptId: W2,
    revision,
    action: ReviewAction.cases.Stop.make({ reason: "Enough" }),
  });

const toWorker = (attemptId: AttemptId, amend?: true) => {
  const fields = {
    constellationId: CID,
    target: MessageTarget.cases.Worker.make({ attemptId }),
    text: "Look at auth.ts",
  };

  return amend === undefined ? C.Message.make(fields) : C.Message.make({ ...fields, amend });
};

const plan = (operation: PlanOperation) =>
  C.Plan.make({ constellationId: CID, operations: [operation] });

const setState = (action: SetConstellationStateAction) =>
  C.SetState.make({ constellationId: CID, action });

/** Every Lead command that reaches the sibling pair SR-2 (or the running review over it). */
const onSibling = (record: ConstellationRecord): ReadonlyArray<[string, ConstellationCommand]> => [
  ["message its Attempt", toWorker(W2)],
  ["amend its Attempt", toWorker(W2, true)],
  [
    "message every worker",
    C.Message.make({ constellationId: CID, target: MessageTarget.cases.All.make({}), text: "Hi" }),
  ],
  ["message an Attempt the graph doesn't hold", toWorker(AttemptId.make("w9"))],
  ["note on its Logbook", C.Note.make({ constellationId: CID, taskId: SR2, text: "Psst" })],
  ["stop it", stop(record)],
  ["stop it at a stale revision", stop(record, 99)],
  [
    "send it back",
    C.Review.make({
      constellationId: CID,
      attemptId: W2,
      revision: revisionOf(record, W2),
      action: ReviewAction.cases.SendBack.make({ reason: "Again", worker: NEW }),
    }),
  ],
  [
    "hand it up",
    C.Review.make({
      constellationId: CID,
      attemptId: W2,
      revision: revisionOf(record, W2),
      action: ReviewAction.cases.HandUp.make({ reason: "Yours" }),
    }),
  ],
  [
    "answer its question",
    C.Answer.make({
      constellationId: CID,
      action: AnswerAction.cases.Question.make({ attemptId: W2, questionId: "q1", text: "Yes" }),
    }),
  ],
  ["cancel its Task", plan(PlanOperation.cases.Cancel.make({ taskId: SR2, revision: 0 }))],
  ["cancel the running review", plan(PlanOperation.cases.Cancel.make({ taskId: SR, revision: 0 }))],
  [
    "edit its Task",
    plan(PlanOperation.cases.Edit.make({ taskId: SR2, revision: 0, task: { title: "Mine now" } })),
  ],
  [
    "add a Task depending on it",
    plan(PlanOperation.cases.Add.make({ task: task(TaskId.make("Z"), [SR2]) })),
  ],
  ["dispatch it", C.Dispatch.make({ constellationId: CID, tasks: [{ taskId: SR2, worker: NEW }] })],
  ["dispatch every ready Task", C.Dispatch.make({ constellationId: CID })],
  ["pause the graph", setState(SetConstellationStateAction.cases.Pause.make({}))],
  ["complete the graph", setState(SetConstellationStateAction.cases.Complete.make({}))],
  ["archive the graph", setState(SetConstellationStateAction.cases.Archive.make({}))],
];

describe("a pair holding the Lead seat leads nothing its pairing hides (V-422)", () => {
  const record = ledBy(ONE);
  const cases = onSibling(record);

  test.each(cases)("%s: refused, nothing committed", (_what, command) => {
    const decision = decide(record, command);

    expect(decision.events).toEqual([]);
    expect(decision.rejection?.findings.map((f) => f.code)).toEqual(["E-SWEEP-INDEPENDENT"]);
  });

  test("every refusal has the same words, so none reveals the target's revision or state", () => {
    const messages = new Set(
      cases.map(([, command]) => JSON.stringify(decide(record, command).rejection?.findings))
    );

    expect(messages.size).toBe(1);
    expect([...messages][0]).not.toContain("revision");
  });

  test("its own pair and the Task beside the review are refused the same way (V-429)", () => {
    const refused = [
      toWorker(W1),
      C.Review.make({
        constellationId: CID,
        attemptId: W1,
        revision: revisionOf(record, W1),
        action: ReviewAction.cases.Stop.make({ reason: "Done" }),
      }),
      plan(PlanOperation.cases.Cancel.make({ taskId: SR1, revision: 0 })),
      C.Dispatch.make({ constellationId: CID, tasks: [{ taskId: A, worker: NEW }] }),
      plan(PlanOperation.cases.Add.make({ task: task(TaskId.make("Z")) })),
    ].map((command) => JSON.stringify(decide(record, command).rejection?.findings));

    expect(new Set(refused)).toEqual(
      new Set([JSON.stringify(decide(record, toWorker(W2)).rejection?.findings)])
    );
  });

  test("its own worker note on its own Task still lands", () => {
    expect(
      decide(record, C.Note.make({ constellationId: CID, taskId: SR1, text: "Mine" })).rejection
    ).toBeNull();
  });

  test("a Lead seat that isn't a pair still leads the sibling pair", () => {
    const unconfined = ledBy(LEAD);

    for (const command of [
      toWorker(W2, true),
      stop(unconfined),
      C.Note.make({ constellationId: CID, taskId: SR2, text: "Lead" }),
    ])
      expect(decide(unconfined, command, as(LEAD)).rejection).toBeNull();

    expect(decide(unconfined, stop(unconfined, 99), as(LEAD)).rejection?.findings[0]?.code).toBe(
      "E-REVISION"
    );
  });

  test("the user still leads the sibling pair while the Lead seat is confined", () => {
    expect(decide(record, stop(record), { kind: "user" }).rejection).toBeNull();
    expect(decide(record, toWorker(W2), { kind: "user" }).rejection).toBeNull();
  });

  test("the other pair holding the seat is confined the same way", () => {
    expect(decide(ledBy(TWO), toWorker(W1), as(TWO)).rejection?.findings[0]?.code).toBe(
      "E-SWEEP-INDEPENDENT"
    );
  });

  test("once both pairs are accepted the review has settled and the seat leads again", () => {
    const settled = withAccepted(record, [SR1, SR2]);

    expect(
      decide(settled, C.Note.make({ constellationId: CID, taskId: SR2, text: "Now" })).rejection
    ).toBeNull();
  });
});

describe("a confined Lead seat and the Loop over its review (V-422)", () => {
  const looped = loopedReview(1).record;

  const seated = {
    ...looped,
    graph: new Constellation({ ...graphData(looped.graph), leadSessionId: ONE }),
  };

  const end = C.Loop.make({
    constellationId: CID,
    taskId: L,
    action: LoopAction.cases.End.make({ reason: "Done" }),
  });

  test("ending the Loop would end the sibling's Round: refused", () => {
    expect(decide(seated, end).rejection?.findings.map((f) => f.code)).toEqual([
      "E-SWEEP-INDEPENDENT",
    ]);
  });

  test("an unconfined Lead ends it", () => {
    const led = {
      ...looped,
      graph: new Constellation({ ...graphData(looped.graph), leadSessionId: LEAD }),
    };

    expect(decide(led, end, as(LEAD)).rejection).toBeNull();
  });
});

describe("the Lead's own session can't be dispatched as a pair (V-422)", () => {
  const fresh = ledBy(LEAD);

  const undispatched = {
    ...fresh,
    graph: new Constellation({ ...graphData(fresh.graph), attempts: [] }),
  };

  test.each([SR, SR1])("%s placed on the Lead's session is refused", (taskId) => {
    const decision = decide(
      undispatched,
      C.Dispatch.make({
        constellationId: CID,
        tasks: [{ taskId, worker: WorkerPlacement.cases.Existing.make({ sessionId: LEAD }) }],
      }),
      { kind: "user" }
    );

    expect(decision.rejection?.findings.map((f) => f.code)).toEqual(["E-SWEEP-INDEPENDENT"]);
    expect(decision.events).toEqual([]);
  });

  test("dispatching every ready Task on the Lead's session is refused too", () => {
    const decision = decide(
      undispatched,
      C.Dispatch.make({
        constellationId: CID,
        defaultWorker: WorkerPlacement.cases.Existing.make({ sessionId: LEAD }),
      }),
      { kind: "user" }
    );

    expect(decision.rejection?.findings.map((f) => f.code)).toEqual(["E-SWEEP-INDEPENDENT"]);
    expect(decision.events).toEqual([]);
  });
});
