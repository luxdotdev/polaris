import { expect, test } from "bun:test";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { gitText } from "./git.ts";
import { commitAll, tempDir, write } from "./testing.ts";
import { workingTreeTooLong, worktreeTooLong } from "./windowsPaths.ts";
import { createWorktree } from "./WorktreeTracker.ts";

/** A Windows path of exactly `length` characters. */
const pathOf = (length: number, fill = "w") => `C:\\${fill.repeat(length - 3)}`;

test("a working tree is refused past 248 characters, on Windows only", () => {
  expect(workingTreeTooLong("win32", pathOf(248))).toBeNull();
  expect(workingTreeTooLong("win32", pathOf(249))).toMatch(/has 249 characters.*at most 248/);
  expect(workingTreeTooLong("darwin", pathOf(249))).toBeNull();
});

test("a Worktree is refused once its git dir passes 220 bytes, and says by how much", () => {
  // `<repo>\.git\worktrees\feature` adds 23 characters.
  const add = (repo: string, name = "feature") =>
    worktreeTooLong("win32", `${repo.replaceAll("\\", "/")}/.git`, `D:\\trees\\${name}`);

  expect(add(pathOf(197))).toBeNull();
  expect(add(pathOf(199))).toMatch(/is 222 bytes.*at most 220.*at least 2 shorter/);
  expect(add(pathOf(199), "featu")).toBeNull();
  // git counts bytes: é is two.
  expect(add(pathOf(120, "é"))).toMatch(/is 260 bytes/);
});

test("a Worktree at a path git on Windows can't enter is refused", () => {
  expect(worktreeTooLong("win32", "C:/repo/.git", pathOf(249))).toMatch(/has 249 characters/);
});

test("creating a Worktree in a repository too deep for Windows fails before git runs", async () => {
  const base = tempDir("polaris-deep-");
  const root = join(base, "r".repeat(210 - base.length - 1));
  mkdirSync(root);
  await gitText(root, ["init", "-q", "-b", "main"]);
  await gitText(root, ["config", "user.name", "Test"]);
  await gitText(root, ["config", "user.email", "test@example.com"]);
  await gitText(root, ["config", "commit.gpgsign", "false"]);
  write(root, "a.txt", "a\n");
  await commitAll(root, "initial");
  const path = join(base, "trees", "feature");
  const options = { repoPath: root, path, branch: "feature", baseRef: null };

  const failure = await createWorktree(options, "win32").then(
    () => null,
    (cause: unknown) => String(cause)
  );

  expect(failure).toMatch(/too long for a Worktree with git on Windows.*at most 220/);
  expect(existsSync(join(base, "trees"))).toBe(false);
  expect(await gitText(root, ["branch", "--list", "feature"])).toBe("");
});
