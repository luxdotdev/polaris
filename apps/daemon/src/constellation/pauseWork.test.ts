import { expect, test } from "bun:test";
import {
  CountSource,
  ExitCondition,
  LoopReading,
  ReviewAction,
  SetConstellationStateAction,
  TaskDefinition,
  TaskSweep,
  WorkerPlacement,
} from "@polaris/protocol";
import {
  A,
  C,
  CID,
  G,
  HOST,
  LEAD,
  apply,
  claimed,
  ctx,
  dispatched,
  draft,
  foldDecision,
  planned,
  task,
} from "../engine/constellation.testing.ts";
import { decideConstellation } from "../engine/constellation.ts";
import { decideConstellationJournal } from "./journal.ts";
import { acceptOf, firstRound, L } from "./loop/loop.testing.ts";
import { roundBasis } from "./loop/model.ts";

const lead = ctx({ binding: { kind: "session", sessionId: LEAD } });

const states = SetConstellationStateAction.cases;

const command = (action: SetConstellationStateAction) =>
  C.SetState.make({ constellationId: CID, action });

const pause = command(states.Pause.make({}));

const resume = command(states.Resume.make({}));

const dispatch = (taskId = A) =>
  C.Dispatch.make({
    constellationId: CID,
    tasks: [{ taskId, worker: WorkerPlacement.cases.New.make({ hostId: HOST }) }],
  });

const gates = () => {
  const paused = apply(dispatched(planned([task(), task(G, [A], "gate")])), pause);
  const review = claimed(paused);
  const attempt = review.graph.attempts[0]!;
  const [accept] = acceptOf(attempt, attempt.revision);

  return { paused: apply(review, accept, lead), value: (r: typeof paused) => r.promoted.size };
};

const checks = () => {
  const round = firstRound(ExitCondition.cases.Checks.make({}));
  const review = apply(foldDecision(undefined, round.events.slice(0, round.planned)), pause);
  const attempt = review.graph.attempts[0]!;
  const [accept] = acceptOf(attempt, attempt.revision);

  return {
    paused: apply(review, accept, lead),
    value: (r: typeof review) => r.graph.loops[0]!.round - 1,
  };
};

const lateCount = () => {
  const round = firstRound(
    ExitCondition.cases.Count.make({
      of: CountSource.cases.OpenVulnerabilities.make({ severity: "high" }),
      atMost: 0,
    })
  );

  const paused = apply(round.record, pause);
  const loop = paused.graph.loops[0]!;

  const journal = decideConstellationJournal(
    paused,
    {
      type: "loopChecked",
      taskId: L,
      round: 1,
      runId: null,
      basis: { attempts: roundBasis(paused.graph, loop), head: null },
      reading: LoopReading.cases.Count.make({ count: 1 }),
    },
    ctx()
  );

  expect(journal.rejection).toBeNull();
  const held = foldDecision(paused, journal.events);
  expect(held.graph.loops[0]?.rounds[0]?.reading).toMatchObject({ count: 1 });

  return { paused: held, value: (r: typeof paused) => r.graph.loops[0]!.round - 1 };
};

test.each([
  { label: "Gate promotion after a worker Claim and non-final Lead Accept", settle: gates },
  { label: "Checks Loop Round after Lead Accept", settle: checks },
  { label: "Count Loop Round after a reading arrives", settle: lateCount },
])("$label waits for Resume", ({ settle }) => {
  const { paused, value } = settle();
  expect(paused.graph.state).toBe("paused");
  expect(paused.graph.attempts.map((a) => a.state)).toEqual(["accepted"]);
  expect(value(paused)).toBe(0);

  const resumed = apply(paused, resume);
  expect(value(resumed)).toBe(1);

  const noted = apply(
    resumed,
    C.Note.make({
      constellationId: CID,
      taskId: resumed.graph.attempts[0]!.taskId,
      text: "No duplicate work",
    }),
    lead
  );

  expect(value(noted)).toBe(1);
});

test.each([
  { name: "ordinary Task", task: task() },
  {
    name: "final Task",
    task: new TaskDefinition({ id: A, title: "Final", brief: "Finish", final: true, kind: "task" }),
  },
  {
    name: "paired Sweep",
    task: new TaskDefinition({
      id: A,
      title: "Pair",
      brief: "Check the code",
      kind: "task",
      sweep: TaskSweep.cases.Paired.make({
        scope: "daemon",
        pairs: [
          { harness: "codex", model: "gpt-6-sol" },
          { harness: "claude", model: "claude-mythos-5-2" },
        ],
      }),
    }),
  },
])("Lead Dispatch cannot start a $name during Pause", ({ task }) => {
  const paused = apply(apply(planned([task]), resume), pause);
  const decision = decideConstellation(paused, dispatch(), lead);

  expect(decision.events).toEqual([]);
  expect(decision.rejection?.findings.map((f) => f.code)).toEqual(["E-STATE"]);
});

test("Lead Stop still settles an Attempt during the user's pause", () => {
  const paused = apply(dispatched(), pause);
  const attempt = paused.graph.attempts[0]!;

  const stopped = apply(
    paused,
    C.Review.make({
      constellationId: CID,
      attemptId: draft().id,
      revision: attempt.revision,
      action: ReviewAction.cases.Stop.make({ reason: "Stop for now" }),
    }),
    lead
  );

  expect(stopped.graph.state).toBe("paused");
  expect(stopped.graph.attempts.map((a) => a.state)).toEqual(["lost"]);
});
