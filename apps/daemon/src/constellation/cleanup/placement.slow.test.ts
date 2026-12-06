import { afterEach, beforeEach, expect, test } from "bun:test";
import { join } from "node:path";
import { TaskDefinition, TaskId, WorktreeRequest } from "@polaris/protocol";
import { Effect, Layer, Schema } from "effect";
import { CID } from "../../engine/constellation.testing.ts";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";
import { encodePlacement, TransferStorage } from "../transfers/storage.ts";
import { ConstellationWorktrees } from "../worktrees.ts";
import { git, initRepo } from "./repo.testing.ts";

let dir = "";

let repo = "";

beforeEach(() => {
  dir = newTempDir("cleanup-placement-");
  ({ repo } = initRepo(dir));
});

afterEach(() => removeTempDir(dir));

const requestJson = Schema.encodeSync(Schema.fromJsonString(WorktreeRequest));

const request = (key: string, worktree: string | null, branch: string | null) =>
  WorktreeRequest.make({
    key,
    constellationId: CID,
    task: new TaskDefinition({ id: TaskId.make("A"), title: "A", brief: "A", kind: "task" }),
    repoPath: repo,
    leadPath: null,
    branchPrefix: "polaris",
    base: null,
    worktree,
    branch,
  });

const run = <A, E>(effect: Effect.Effect<A, E, ConstellationWorktrees | TransferStorage>) =>
  Effect.runPromise(
    effect.pipe(
      Effect.provide(
        ConstellationWorktrees.layer.pipe(
          Layer.provideMerge(TransferStorage.layer(join(dir, "transfers.sqlite")))
        )
      )
    )
  );

test("a worktree the user re-creates where a removed managed one stood is not managed (V-9)", async () => {
  const again = await run(
    Effect.gen(function* () {
      const worktrees = yield* ConstellationWorktrees;
      const storage = yield* TransferStorage;
      const first = request("k1", null, null);
      const managed = yield* worktrees.prepare(first);
      expect(managed.managed).toBe(true);

      // Cleanup removed it and marked its placement removed.
      git(repo, "worktree", "remove", managed.worktree);
      yield* storage.put(
        "placements",
        "k1",
        encodePlacement({ request: requestJson(first), prepared: managed, removed: true })
      );

      // The user checks the branch out at the same path by hand and dispatches into it.
      git(repo, "worktree", "add", "-q", managed.worktree, managed.branch);

      return yield* worktrees.prepare(request("k2", managed.worktree, managed.branch));
    })
  );

  expect(again.managed).toBe(false);
});
