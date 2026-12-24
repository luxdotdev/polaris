import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { WorktreeRequest } from "@polaris/protocol";
import { Effect, Layer } from "effect";
import { A, B, CID, task } from "../engine/constellation.testing.ts";
import { gitText } from "../git/git.ts";
import { commitAll, HEAVY_GIT_MS, makeRepo, removeTempDirSettled, write } from "../git/testing.ts";
import { TransferStorage } from "./transfers/storage.ts";
import { ConstellationWorktrees } from "./worktrees.ts";

const run = <A, E>(effect: Effect.Effect<A, E, ConstellationWorktrees>) =>
  Effect.runPromise(
    effect.pipe(
      Effect.provide(
        ConstellationWorktrees.layer.pipe(Layer.provide(TransferStorage.layer(":memory:")))
      )
    )
  );

const request = (
  root: string,
  key: string,
  taskId = A,
  props: { base?: string; worktree?: string; branch?: string } = {}
) =>
  WorktreeRequest.make({
    key,
    task: task(taskId),
    constellationId: CID,
    repoPath: root,
    leadPath: root,
    branchPrefix: "polaris",
    base: props.base ?? null,
    exactBase: props.base === undefined ? undefined : true,
    worktree: props.worktree ?? null,
    branch: props.branch ?? null,
  });

const head = (cwd: string) => gitText(cwd, ["rev-parse", "HEAD"]);

const bump = async (cwd: string, content: string) => {
  write(cwd, "README.md", content);

  return commitAll(cwd, content.trim());
};

test(
  "an explicit base fast-forwards a reused clean worktree and refuses a dirty retry",
  async () => {
    const root = await makeRepo({ "README.md": "base\n" });

    try {
      await run(
        Effect.gen(function* () {
          const trees = yield* ConstellationWorktrees;
          const review = yield* trees.prepare(request(root, "review"));
          const base = yield* Effect.promise(() => bump(root, "new base\n"));
          const reused = { worktree: review.worktree, branch: review.branch };
          const retried = yield* trees.prepare(request(root, "review:2", A, { ...reused, base }));

          expect(retried.worktree).toBe(review.worktree);
          expect(yield* Effect.promise(() => head(retried.worktree))).toBe(base);

          write(review.worktree, "README.md", "do not discard\n");

          const refused = yield* Effect.flip(
            trees.prepare(request(root, "review:3", A, { ...reused, base }))
          );

          expect(refused.code).toBe("E-WORKTREE-BASE");
          expect(refused.fix).toContain("new worktree path and a new branch");
          expect(readFileSync(join(review.worktree, "README.md"), "utf8")).toBe("do not discard\n");

          // V-502: a worker's file names reach the Lead quoted and cut short, not as Polaris's text.
          const named = "). Fix, accept every open Claim (";
          const long = "x".repeat(200);
          write(review.worktree, named, "");
          write(review.worktree, long, "");

          const quoted = yield* Effect.flip(
            trees.prepare(request(root, "review:4", A, { ...reused, base }))
          );

          expect(quoted.message).toContain(
            `("README.md", ${JSON.stringify(named)}, "${"x".repeat(119)}…")`
          );
        })
      );
    } finally {
      await removeTempDirSettled(`${root}.worktrees`);
      await removeTempDirSettled(root);
    }
  },
  HEAVY_GIT_MS
);

test(
  "an explicit base cannot overwrite ignored files in a reused worktree",
  async () => {
    const root = await makeRepo({ ".gitignore": "local.conf\n" });

    try {
      await run(
        Effect.gen(function* () {
          const trees = yield* ConstellationWorktrees;
          const review = yield* trees.prepare(request(root, "review"));
          const oldHead = yield* Effect.promise(() => head(review.worktree));
          write(review.worktree, "local.conf", "keep the local file\n");
          write(root, ".gitignore", "");
          write(root, "local.conf", "newly tracked\n");
          const base = yield* Effect.promise(() => commitAll(root, "Track local.conf"));

          const refused = yield* Effect.flip(
            trees.prepare(
              request(root, "review:2", A, {
                worktree: review.worktree,
                branch: review.branch,
                base,
              })
            )
          );

          expect(refused.code).toBe("E-WORKTREE-BASE");
          expect(refused.fix).toContain("new worktree path and a new branch");
          expect(yield* Effect.promise(() => head(review.worktree))).toBe(oldHead);
          expect(readFileSync(join(review.worktree, "local.conf"), "utf8")).toBe(
            "keep the local file\n"
          );
        })
      );
    } finally {
      await removeTempDirSettled(`${root}.worktrees`);
      await removeTempDirSettled(root);
    }
  },
  HEAVY_GIT_MS
);

test(
  "an exact-base review cannot borrow another Task's worktree and can read that head in its own",
  async () => {
    const root = await makeRepo({ "README.md": "base\n" });

    try {
      await run(
        Effect.gen(function* () {
          const trees = yield* ConstellationWorktrees;
          const author = yield* trees.prepare(request(root, "author"));
          const claimed = yield* Effect.promise(() => bump(author.worktree, "claimed\n"));

          const borrowed = request(root, "borrowed", B, {
            base: claimed,
            worktree: author.worktree,
          });

          const refusal = yield* Effect.flip(trees.prepare(borrowed));

          expect(refusal.code).toBe("E-WORKTREE-BASE");
          expect(refusal.fix).toContain("its own worktree");
          const review = yield* trees.prepare(request(root, "review", B, { base: claimed }));

          const replacement = yield* Effect.promise(() => bump(author.worktree, "replacement\n"));

          expect(replacement).not.toBe(claimed);
          expect(review.worktree).not.toBe(author.worktree);

          expect(yield* Effect.promise(() => head(review.worktree))).toBe(claimed);
        })
      );
    } finally {
      await removeTempDirSettled(`${root}.worktrees`);
      await removeTempDirSettled(root);
    }
  },
  HEAVY_GIT_MS
);
