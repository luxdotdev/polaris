import { expect, test } from "bun:test";
import {
  PlanOperation,
  SessionId,
  TaskDefinition,
  TaskSweep,
  WorktreeRequest,
} from "@polaris/protocol";
import { Effect } from "effect";
import { A, C, CID, LEAD, apply, ctx, planned } from "../engine/constellation.testing.ts";
import { projectTaskText } from "./taskText.ts";
import { placementBranch, reserveGeneratedBranch } from "./worktreeBranch.ts";

const review = new TaskDefinition({
  id: A,
  kind: "task",
  title: "Review catalog",
  brief: "Read catalog notes",
  area: ["catalog/item.ts"],
  criteria: ["Check the ordering"],
  sweep: TaskSweep.cases.Paired.make({
    scope: "catalog",
    pairs: [
      { harness: "codex", model: "model-a" },
      { harness: "claude", model: "model-b" },
    ],
  }),
});

const plan = C.Plan.make({
  constellationId: CID,
  operations: [PlanOperation.cases.Add.make({ task: review })],
});

test.each([true, false])(
  "a generated pair's description and new local branch keep the review Task's author (owner=%s)",
  async (owner) => {
    const record = apply(
      planned([]),
      plan,
      owner ? ctx() : ctx({ binding: { kind: "session", sessionId: LEAD } })
    );

    const task = record.graph.tasks.find((t) => t.parent === A)!;

    const projected = await Effect.runPromise(
      projectTaskText(record, task, SessionId.make("pair"), () => Effect.succeed(false))
    );

    for (const text of [review.title, review.brief, ...review.area, ...review.criteria])
      expect(
        [projected.title, projected.brief, ...projected.area, ...projected.criteria]
          .join("\n")
          .includes(text)
      ).toBe(owner);

    const request = new WorktreeRequest({
      constellationId: CID,
      task,
      key: "plan",
      repoPath: "/example",
      base: null,
      leadPath: null,
      worktree: null,
      branch: null,
      branchPrefix: "polaris",
    });

    const titleSources = record.taskSources.get(task.id)?.get(task.title);
    const ordinary = { branch: placementBranch(request, null) };
    const generic = Effect.sync(() => ({ branch: placementBranch(request, null, true) }));

    for (const fenced of [null, SessionId.make("unrelated"), LEAD]) {
      const privacy = {
        exposed: (id: SessionId) => id === fenced,
        serialize: <A, E, R>(effect: Effect.Effect<A, E, R>) => effect,
      };

      const reserved = await Effect.runPromise(
        reserveGeneratedBranch({ privacy, titleSources }, ordinary, generic, Effect.succeed)
      );

      expect(reserved.branch).toBe(
        !owner && fenced === LEAD
          ? "polaris/c1/A-1-task"
          : "polaris/c1/A-1-review-catalog-codex-model-a"
      );
    }

    expect(placementBranch(request, "existing-branch", true)).toBe("existing-branch");
  }
);
