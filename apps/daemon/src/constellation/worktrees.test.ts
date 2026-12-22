import { expect, test } from "bun:test";
import { posix, win32 } from "node:path";
import { WorktreeRequest } from "@polaris/protocol";
import { CID, task, A } from "../engine/constellation.testing.ts";
import { requestPath } from "./worktrees.ts";

test.each([
  ["win32", win32, "D:\\a\\_temp\\repo", "D:\\a\\_temp\\repo.worktrees\\c1\\A"],
  ["posix", posix, "/tmp/repo", "/tmp/repo.worktrees/c1/A"],
] as const)(
  "a generated %s worktree path is native and a retry naming it keeps its identity",
  (_, paths, repoPath, expected) => {
    const request = (worktree: string | null) =>
      WorktreeRequest.make({
        key: "dispatch",
        task: task(A),
        constellationId: CID,
        repoPath,
        leadPath: repoPath,
        branchPrefix: "polaris",
        base: null,
        worktree,
        branch: null,
      });

    const generated = requestPath(request(null), paths);

    expect(generated).toBe(expected);
    expect(requestPath(request(generated), paths)).toBe(generated);
  }
);
