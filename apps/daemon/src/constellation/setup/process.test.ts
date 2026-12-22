import { expect, test } from "bun:test";
import { ConstellationId, TaskId, WorktreeSetupRun } from "@polaris/protocol";
import { Effect } from "effect";
import { delimiter } from "node:path";
import { hostProgram, plantAll, ranOf } from "../../git/planted.testing.ts";
import { tempDir } from "../../git/testing.ts";
import { envValue } from "../../platform/processes.ts";
import { executeSetup } from "./process.ts";

const run = (command: string, cwd: string) =>
  new WorktreeSetupRun({
    id: "setup-1",
    constellationId: ConstellationId.make("c-1"),
    taskId: TaskId.make("t-1"),
    command,
    cwd,
    fingerprint: null,
    status: "running",
    output: "",
    exitCode: null,
    startedAt: new Date().toISOString(),
    endedAt: null,
  });

test("a setup's command is the Host's on PATH, never one planted in the worktree", async () => {
  const worktree = tempDir("polaris-setup-");
  const bin = tempDir("polaris-setup-bin-");
  const planted = plantAll(worktree, "zzpolaris");
  hostProgram(bin, "zzpolaris", "host-program");

  // cmd.exe looks in its cwd first; sh reads an empty or `.` PATH entry as the cwd.
  const source = {
    PATH: ["", ".", bin].join(delimiter),
    PATHEXT: ".COM;.EXE;.BAT;.CMD",
    SystemRoot: envValue(process.env, "SystemRoot"),
  };

  const done = await Effect.runPromise(
    Effect.scoped(executeSetup(run("zzpolaris", worktree), { source }))
  );

  expect({ output: done.output.trim(), exitCode: done.exitCode }).toEqual({
    output: "host-program",
    exitCode: 0,
  });
  expect(ranOf(planted)).toEqual([]);
}, 30_000);
