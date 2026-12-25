import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type ConstellationId,
  PreparedWorktree,
  TaskDefinition,
  TaskId,
  WorktreeRequest,
} from "@polaris/protocol";
import { Effect, Schema } from "effect";
import type { OccupancySource } from "./occupancy.ts";
import { encodePlacement, TransferStorage } from "../transfers/storage.ts";

const ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.com",
};

export const git = (cwd: string, ...args: ReadonlyArray<string>): string => {
  const result = Bun.spawnSync(["git", "-c", "core.hooksPath=/dev/null", ...args], {
    cwd,
    env: ENV,
  });

  if (result.exitCode !== 0)
    throw new Error(`git ${args.join(" ")}: ${new TextDecoder().decode(result.stderr)}`);

  return new TextDecoder().decode(result.stdout).trim();
};

/**
 * A repository whose main worktree sits on `trunk` while the Lead works in a linked checkout
 * of `main` (the lead branch); `.gitignore` ignores `cache/`. `* -text` keeps checkouts byte-equal
 * under any `core.autocrlf`: the Daemon's git reads the Host's config, these helpers' git none.
 */
export const initRepo = (dir: string) => {
  const repo = join(dir, "repo");
  mkdirSync(repo, { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  writeFileSync(join(repo, ".gitignore"), "cache/\n");
  writeFileSync(join(repo, ".gitattributes"), "* -text\n");
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "base");
  git(repo, "checkout", "-q", "-b", "trunk");
  const lead = join(dir, "lead");
  git(repo, "worktree", "add", "-q", lead, "main");

  return { repo, lead };
};

/** A worker worktree on its own branch with one commit, merged into main when `merged`. */
export const workerTree = (lead: string, path: string, branch: string, merged: boolean) => {
  git(lead, "worktree", "add", "-q", "-b", branch, path, "main");
  writeFileSync(join(path, `${branch.replaceAll("/", "-")}.txt`), branch);
  git(path, "add", ".");
  git(path, "commit", "-q", "-m", branch);

  if (merged) git(lead, "merge", "-q", "--no-edit", branch);

  return path;
};

export const prepared = (repo: string, worktree: string, branch: string, managed = true) =>
  PreparedWorktree.make({
    repoPath: repo,
    worktree,
    branch,
    base: "main",
    managed,
    managedBranch: true,
  });

const requestJson = Schema.encodeSync(Schema.fromJsonString(WorktreeRequest));

/** Records a placement as `ConstellationWorktrees.prepare` would have. */
export const place = (constellationId: ConstellationId, placement: PreparedWorktree, key: string) =>
  Effect.gen(function* () {
    const storage = yield* TransferStorage;

    const request = WorktreeRequest.make({
      key,
      constellationId,
      task: new TaskDefinition({ id: TaskId.make(key), title: key, brief: key, kind: "task" }),
      repoPath: placement.repoPath,
      leadPath: null,
      branchPrefix: "polaris",
      base: null,
      worktree: null,
      branch: null,
    });

    yield* storage.put(
      "placements",
      key,
      encodePlacement({ request: requestJson(request), prepared: placement, removed: false })
    );
  });

/** Occupancy read from `read` alone, with nothing kept out while a worktree is removed. */
export const unfenced = (read: OccupancySource["read"]): OccupancySource => ({
  read,
  readLast: read,
  whileRemoving: (_worktree, removal) => removal,
});

export const branchExists = (repo: string, branch: string) =>
  git(repo, "branch", "--list", branch) !== "";
