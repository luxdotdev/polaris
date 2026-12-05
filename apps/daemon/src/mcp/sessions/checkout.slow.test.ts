import { expect, test } from "bun:test";
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { Effect } from "effect";
import { tempDir } from "../../engine/testing.ts";
import { gitCheckout } from "./checkout.ts";

const git = (cwd: string, ...args: ReadonlyArray<string>) => {
  const run = Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@t", ...args], {
    cwd,
  });

  if (run.exitCode !== 0) throw new Error(run.stderr.toString());
};

test("a directory's checkout is its own worktree's top, whichever worktree nests in another", async () => {
  const root = realpathSync(tempDir());
  const repo = join(root, "repo");

  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  git(repo, "commit", "-q", "--allow-empty", "-m", "init");
  git(repo, "worktree", "add", "-q", "-b", "feature", join(repo, "nested", "feature"));
  git(repo, "worktree", "add", "-q", "-b", "side", join(root, "side"));
  mkdirSync(join(repo, "nested", "feature", "src"));
  mkdirSync(join(root, "plain"));

  const probe = (path: string) => Effect.runPromise(gitCheckout(path));

  expect(await probe(join(repo, "nested", "feature", "src"))).toEqual({
    toplevel: join(repo, "nested", "feature"),
    repo,
  });
  expect(await probe(join(root, "side"))).toEqual({ toplevel: join(root, "side"), repo });
  expect(await probe(repo)).toEqual({ toplevel: repo, repo });
  expect(await probe(join(root, "plain"))).toBeNull();
});
