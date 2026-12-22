import { expect } from "bun:test";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { loadBundle } from "@polaris/docs";
import { WorktreeSetupRun } from "@polaris/protocol";
import { ConstellationId, TaskId } from "@polaris/protocol";
import { Effect } from "effect";
import { gitText, HOOKS_OFF } from "../../git/git.ts";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";
import { posixTest } from "../../platform/testing.ts";
import { setupCommand } from "./index.ts";
import { executeSetup } from "./process.ts";

const repo = resolve(import.meta.dir, "../../../../..");

posixTest("setup commands here are POSIX shell lines (ENG-318)")(
  "a fresh worktree of this repository gets packages/docs/dist from its default setup",
  async () => {
    const parent = newTempDir("polaris-docs-setup-");
    const worktree = join(parent, "w");

    try {
      await gitText(repo, [...HOOKS_OFF, "worktree", "add", "--detach", worktree, "HEAD"]);

      const command = await Effect.runPromise(setupCommand(worktree, null));
      expect(command).toBe("bun install && bun run worktree:setup");

      const run = await Effect.runPromise(
        Effect.scoped(
          executeSetup(
            new WorktreeSetupRun({
              id: "docs-setup",
              constellationId: ConstellationId.make("C"),
              taskId: TaskId.make("A"),
              command,
              cwd: worktree,
              fingerprint: null,
              status: "running",
              output: "",
              exitCode: null,
              startedAt: new Date().toISOString(),
              endedAt: null,
            })
          )
        )
      );

      expect({ status: run.status, output: run.status === "completed" ? "" : run.output }).toEqual({
        status: "completed",
        output: "",
      });

      const text = await readFile(join(worktree, "packages/docs/dist/docs-bundle.json"), "utf8");
      expect(loadBundle(text).sections.length).toBeGreaterThan(0);
    } finally {
      await gitText(repo, [...HOOKS_OFF, "worktree", "remove", "--force", worktree]).catch(
        () => {}
      );
      removeTempDir(parent);
    }
  },
  600_000
);
