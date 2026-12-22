import { describe, expect, test } from "bun:test";
import {
  AttemptCause,
  type ConstellationCommand,
  HarnessSelection,
  PlanOperation,
  ReviewAction,
  SessionId,
  Task,
  Constellation,
  TaskDefinition,
  TaskId,
  TaskSweep,
  WorkerPlacement,
} from "@polaris/protocol";
import { Struct } from "effect";
import { decideConstellation } from "../../engine/constellation.ts";
import {
  A,
  C,
  CID,
  HOST,
  apply,
  ctx,
  draft,
  planned,
  task,
} from "../../engine/constellation.testing.ts";
import type { ConstellationRecord } from "../../store/constellation.ts";
import { pairTasks } from "./declare.ts";
import { pairSelection } from "./pairing.ts";
import { selectWorker } from "../../harness/constellation/worker.ts";
import { projectTask } from "../projections.ts";

const SR = TaskId.make("SR");

const SR1 = TaskId.make("SR-1");

const SR2 = TaskId.make("SR-2");

const CODEX = { harness: "codex", model: "gpt-6-sol", daybreak: true };

const CLAUDE = { harness: "claude", model: "claude-mythos-5-2" };

const review = (
  pairs: ReadonlyArray<{ harness: string; model: string; daybreak?: boolean; scope?: string }> = [
    CODEX,
    CLAUDE,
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

const add = (definition: TaskDefinition) =>
  C.Plan.make({
    constellationId: CID,
    operations: [PlanOperation.cases.Add.make({ task: definition })],
  });

const codes = (record: ConstellationRecord, command: ConstellationCommand, context = ctx()) =>
  decideConstellation(record, command, context).rejection?.findings.map((f) => f.code) ?? [];

const taskOf = (record: ConstellationRecord, id: TaskId) =>
  record.graph.tasks.find((t) => t.id === id);

/** Each Attempt as `id task session state cause`. */
const started = (record: ConstellationRecord) =>
  record.graph.attempts.map((a) => `${a.id} ${a.taskId} ${a.sessionId} ${a.state} ${a.cause._tag}`);

const NEW = WorkerPlacement.cases.New.make({ hostId: HOST });

const worker = (taskId: TaskId, id: string) => draft(taskId, id, SessionId.make(`${id}-session`));

const dispatchReview = (
  record: ConstellationRecord,
  attempts = [worker(SR1, "w1"), worker(SR2, "w2")]
) =>
  apply(
    record,
    C.Dispatch.make({ constellationId: CID, tasks: [{ taskId: SR, worker: NEW }] }),
    ctx({ attempts })
  );

describe("a paired Sweeps review Task at Plan", () => {
  test("Dispatch can turn off Daybreak on an inherited retired Model", () => {
    const legacy = new HarnessSelection({ model: "daybreak-blue" });
    const off = new HarnessSelection({ daybreak: false });
    const lead = { harness: "claude", model: null, effort: null };

    for (const choice of [
      selectWorker(off, legacy, null, lead),
      selectWorker(off, null, legacy, lead),
    ]) {
      expect(choice).toMatchObject({ harness: "codex", model: "gpt-6-sol" });
      expect(choice.daybreak).not.toBe(true);
    }
  });

  const legacyReview = () => {
    const record = planned([review()]);

    const sweep = review([
      { harness: "codex", model: "daybreak-blue" },
      { harness: "codex", model: "gpt-6-sol" },
    ]).sweep;

    const parent = new Task(Struct.assign(taskOf(record, SR)!, { sweep }));

    return {
      ...record,
      graph: new Constellation(
        Struct.assign(record.graph, { tasks: [parent, ...pairTasks(parent)] })
      ),
    };
  };

  test("a stored duplicate pair does not block unrelated Plan operations", () => {
    const record = apply(legacyReview(), add(task(A)));
    expect(taskOf(record, A)?.id).toBe(A);

    const edit = C.Plan.make({
      constellationId: CID,
      operations: [
        PlanOperation.cases.Edit.make({ taskId: SR, revision: 0, task: { brief: "Again" } }),
      ],
    });

    expect(codes(record, edit)).toContain("E-SWEEP-PAIRS");
  });

  test.each([SR, SR1, null])("Dispatch refuses a stored duplicate pair via %s", (taskId) => {
    const command = C.Dispatch.make({
      constellationId: CID,
      tasks: taskId === null ? [] : [{ taskId, worker: NEW }],
    });

    const result = decideConstellation(
      legacyReview(),
      command,
      ctx({ attempts: [worker(SR1, "w1"), worker(SR2, "w2")] })
    );

    expect(result.rejection?.findings.map((f) => f.code)).toEqual(["E-SWEEP-PAIRS"]);
    expect(result.rejection?.findings[0]?.message).toContain("SR");
  });

  test("provider prefixes cannot distinguish a retired Model from Sol", () => {
    const alias = { harness: "codex", model: "openai/daybreak-blue" };
    expect(
      codes(planned([]), add(review([alias, { harness: "codex", model: "gpt-6-sol" }])))
    ).toContain("E-SWEEP-PAIRS");
    expect(
      codes(planned([]), add(review([alias, { harness: "codex", model: "gpt-6-luna" }])))
    ).toEqual([]);
  });

  test("dispatch reads stored legacy pairs and suggestions even with an effort override", () => {
    const alias = { harness: "codex", model: "daybreak-blue" };

    const pair = pairSelection({
      sweep: TaskSweep.cases.Pair.make({ of: SR, scope: "src", ...alias, effort: null }),
    });

    expect(pair).toEqual(new HarnessSelection(CODEX));
    const lead = { harness: "claude", model: null, effort: null };
    expect(
      selectWorker(
        new HarnessSelection({ effort: "high" }),
        new HarnessSelection(alias),
        null,
        lead
      )
    ).toMatchObject({ ...CODEX, effort: "high" });
    expect(
      selectWorker(new HarnessSelection({ model: "gpt-6.3-astra" }), pair, null, lead).daybreak
    ).not.toBe(true);
  });

  test("a suggested alias without a Harness runs on Codex rather than inheriting the Lead's Harness", () => {
    const suggested = new HarnessSelection({ model: "daybreak-blue" });

    const definition = new TaskDefinition({
      id: A,
      kind: "task",
      title: "A",
      brief: "Work",
      suggested,
    });

    const choice = taskOf(planned([definition]), A)!.suggested;

    expect(choice).toMatchObject({ model: "gpt-6-sol", daybreak: true });
    expect(
      selectWorker(null, choice, null, { harness: "claude", model: null, effort: null })
    ).toMatchObject(CODEX);
  });

  test("normalizes retired picks and rejects two pairs differing only by Daybreak", () => {
    const alias = { harness: "codex", model: "daybreak-blue" };
    const record = planned([review([alias, CLAUDE])]);
    expect(taskOf(record, SR)?.sweep).toMatchObject({ pairs: [CODEX, CLAUDE] });
    expect(taskOf(record, SR1)?.suggested).toEqual(new HarnessSelection(CODEX));
    expect(codes(planned([]), add(review([alias, { ...CODEX, daybreak: false }])))).toContain(
      "E-SWEEP-PAIRS"
    );
  });

  test("declares one worker Task per pair, on that pair's Harness and Model", () => {
    const record = planned([review()]);

    expect(record.graph.tasks.map((t) => t.id)).toEqual([SR, SR1, SR2]);
    expect(taskOf(record, SR1)).toMatchObject({
      parent: SR,
      kind: "task",
      title: "Security review · codex gpt-6-sol · Daybreak",
      area: ["apps/api"],
      criteria: ["Every route under apps/api is covered"],
      suggested: new HarnessSelection(CODEX),
      sweep: TaskSweep.cases.Pair.make({ of: SR, scope: "apps/api", ...CODEX, effort: null }),
    });
    expect(taskOf(record, SR2)).toMatchObject({
      suggested: new HarnessSelection(CLAUDE),
      sweep: TaskSweep.cases.Pair.make({ of: SR, scope: "apps/api", ...CLAUDE, effort: null }),
    });
    // The review Task is their container: ready while a worker is.
    expect(projectTask(record, taskOf(record, SR)!).state).toBe("ready");
  });

  test("a worker's brief names its scope, the Sweep tools, working alone, and the Lead's brief", () => {
    const brief = taskOf(planned([review()]), SR1)!.brief;

    expect(brief).toContain('sweep_start { scope: "apps/api" }');
    expect(brief).toContain("vulnerability_record");
    expect(brief).toContain("sweep_finish");
    expect(brief).toContain("Don't message SR's other workers");
    expect(brief).toContain("write no report file");
    expect(brief).toContain(
      "Don't open another pair's worktree, and don't read its branch or refs"
    );
    expect(brief).toContain("no git log --all");
    expect(brief).toContain("Publish nothing until SR settles");
    expect(brief).toContain("Look hardest at tenant isolation.");
  });

  test("a pair given its own part of the scope sweeps that part", () => {
    const record = planned([
      review([
        { ...CODEX, scope: "apps/api/auth" },
        { ...CLAUDE, scope: "apps/api/billing" },
      ]),
    ]);

    expect(taskOf(record, SR1)?.sweep).toMatchObject({ scope: "apps/api/auth" });
    expect(taskOf(record, SR2)?.brief).toContain('sweep_start { scope: "apps/api/billing" }');
    expect(taskOf(record, SR2)?.brief).toContain("each sweeping a part of apps/api");
  });

  test.each([
    {
      name: "Daybreak Red",
      definition: review([{ harness: "codex", model: "daybreak-red" }, CLAUDE]),
      code: "E-DAYBREAK",
    },
    {
      name: "Daybreak outside Codex",
      definition: review([CODEX, { ...CLAUDE, daybreak: true }]),
      code: "E-DAYBREAK",
    },
    { name: "one pair", definition: review([CODEX]), code: "E-SWEEP-PAIRS" },
    { name: "a Gate", definition: review([CODEX, CLAUDE], "gate"), code: "E-SWEEP-GATE" },
    {
      name: "a worker Task declared by hand",
      definition: new TaskDefinition({
        id: SR1,
        title: "Mine",
        kind: "task",
        brief: "",
        parent: SR,
        suggested: new HarnessSelection(CODEX),
        sweep: TaskSweep.cases.Pair.make({ of: SR, scope: "x", ...CODEX, effort: null }),
      }),
      code: "E-SWEEP-PAIR",
    },
  ])("refuses $name", ({ definition, code }) => {
    expect(codes(planned([]), add(definition))).toContain(code);
  });

  test("accepts eight distinct pairs but refuses a ninth", () => {
    const pairs = Array.from({ length: 9 }, (_, i) => ({
      harness: "codex",
      model: `fixture-${i + 1}.0`,
    }));

    const record = apply(planned([]), add(review(pairs.slice(0, 8))));

    expect(record.graph.tasks.filter((entry) => entry.parent === SR)).toHaveLength(8);
    const rejected = decideConstellation(planned([]), add(review(pairs)), ctx());
    expect(rejected.rejection?.findings.map((f) => [f.code, f.message])).toEqual([
      ["E-SWEEP-PAIRS", "SR names 9 Harness and Model pairs"],
    ]);
  });

  test("refuses when a worker Task's id is taken, and declares nothing", () => {
    const record = planned([task(SR1)]);
    const decision = decideConstellation(record, add(review()), ctx());

    expect(decision.rejection?.findings.map((f) => f.code)).toEqual(["E-TASK-EXISTS"]);
    expect(decision.events).toEqual([]);
  });

  test("a pair's Harness and Model are fixed, and nothing else nests under the review Task", () => {
    const record = planned([review()]);

    const edit = C.Plan.make({
      constellationId: CID,
      operations: [
        PlanOperation.cases.Edit.make({
          taskId: SR1,
          revision: 0,
          task: { suggested: new HarnessSelection(CLAUDE) },
        }),
      ],
    });

    expect(codes(record, edit)).toEqual(["E-SWEEP-PAIR"]);
    expect(
      codes(
        record,
        add(new TaskDefinition({ id: A, title: "A", kind: "task", brief: "", parent: SR }))
      )
    ).toEqual(["E-SWEEP-CHILD"]);
  });

  test("an Edit of the review Task's brief keeps its pairs", () => {
    const record = apply(
      planned([review()]),
      C.Plan.make({
        constellationId: CID,
        operations: [
          PlanOperation.cases.Edit.make({ taskId: SR, revision: 0, task: { brief: "Again." } }),
        ],
      })
    );

    expect(taskOf(record, SR)).toMatchObject({
      brief: "Again.",
      sweep: TaskSweep.cases.Paired.make({ scope: "apps/api", pairs: [CODEX, CLAUDE] }),
    });
  });

  test("a worker's proposal can't declare paired Sweeps", () => {
    const record = apply(
      planned([task(A)]),
      C.Dispatch.make({ constellationId: CID }),
      ctx({ attempts: [draft()] })
    );

    expect(
      codes(
        record,
        C.WorkerPropose.make({ constellationId: CID, attemptId: draft().id, task: review() }),
        ctx({ binding: { kind: "session", sessionId: draft().sessionId } })
      )
    ).toEqual(["E-SWEEP-PROPOSAL"]);
  });
});

describe("dispatching a paired Sweeps review Task", () => {
  test("naming the one review Task starts a worker on every pair", () => {
    const record = dispatchReview(planned([review()]));

    expect(started(record)).toEqual([
      "w1 SR-1 w1-session working Initial",
      "w2 SR-2 w2-session working Initial",
    ]);
    expect(record.graph.attempts.some((a) => a.taskId === SR)).toBe(false);
    expect(projectTask(record, taskOf(record, SR)!).state).toBe("working");
  });

  test("dispatching every ready Task starts them too", () => {
    const record = apply(
      planned([review()]),
      C.Dispatch.make({ constellationId: CID, defaultWorker: NEW }),
      ctx({ attempts: [worker(SR1, "w1"), worker(SR2, "w2")] })
    );

    expect(record.graph.attempts.map((a) => a.taskId)).toEqual([SR1, SR2]);
  });

  test("naming it again starts only the workers that are not sweeping", () => {
    let record = dispatchReview(planned([review()]));

    // Nothing to start: both workers hold an Attempt.
    expect(
      codes(record, C.Dispatch.make({ constellationId: CID, tasks: [{ taskId: SR, worker: NEW }] }))
    ).toEqual(["E-NOT-READY"]);

    record = apply(
      record,
      C.Review.make({
        constellationId: CID,
        attemptId: worker(SR2, "w2").id,
        revision: 0,
        action: ReviewAction.cases.Stop.make({ reason: "Its Harness is out of capacity" }),
      })
    );
    record = dispatchReview(record, [
      draft(
        SR2,
        "w3",
        SessionId.make("w3-session"),
        AttemptCause.cases.Followup.make({ ref: worker(SR2, "w2").id })
      ),
    ]);

    expect(started(record)).toEqual([
      "w1 SR-1 w1-session working Initial",
      "w2 SR-2 w2-session lost Initial",
      "w3 SR-2 w3-session working Followup",
    ]);
  });

  test("the review Task and one of its workers named together is a duplicate", () => {
    expect(
      codes(
        planned([review()]),
        C.Dispatch.make({
          constellationId: CID,
          tasks: [
            { taskId: SR, worker: NEW },
            { taskId: SR1, worker: NEW },
          ],
        }),
        ctx({ attempts: [worker(SR1, "w1"), worker(SR2, "w2")] })
      )
    ).toContain("E-DISPATCH-DUPLICATE");
  });

  test("the workers of one review Task can't message each other; another Task's worker still can", () => {
    const record = apply(
      planned([review(), task(A)]),
      C.Dispatch.make({ constellationId: CID, defaultWorker: NEW }),
      ctx({ attempts: [worker(SR1, "w1"), worker(SR2, "w2"), draft(A, "a1")] })
    );

    const from = (attemptId: string, sessionId: string, to: TaskId) =>
      [
        C.WorkerMessage.make({
          constellationId: CID,
          attemptId: worker(SR1, attemptId).id,
          to,
          text: "What did you find in auth?",
        }),
        ctx({ binding: { kind: "session", sessionId: SessionId.make(sessionId) } }),
      ] as const;

    expect(codes(record, ...from("w1", "w1-session", SR2))).toEqual(["E-SWEEP-INDEPENDENT"]);
    expect(codes(record, ...from("w2", "w2-session", SR1))).toEqual(["E-SWEEP-INDEPENDENT"]);
    expect(codes(record, ...from("w1", "w1-session", A))).toEqual([]);
  });
});
