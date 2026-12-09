import { afterEach, expect, test } from "bun:test";
import { Effect } from "effect";
import {
  helperAlive,
  helperPidFile,
  helperPids,
  helperScript,
  HELPER_ESCAPES,
  killHelpers,
  MACOS_ONLY,
} from "../../harness/acp/testing/leftHelpers.ts";
import { shellFake } from "../../harness/testing/shellFake.ts";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";
import { usageCommand } from "./command.ts";

const dirs: Array<string> = [];

afterEach(() => {
  killHelpers();

  for (const dir of dirs.splice(0)) removeTempDir(dir);
});

for (const escape of HELPER_ESCAPES)
  test.skipIf(process.platform !== "darwin")(
    `f ${escape}: a helper left by a usage command is gone once it returns (${MACOS_ONLY})`,
    async () => {
      const bin = newTempDir("polaris-usage-helper-");
      dirs.push(bin);
      const pidFile = helperPidFile();
      const cli = shellFake(bin, "agy", `${helperScript(escape, pidFile)}\necho '[]'`);

      const output = await Effect.runPromise(usageCommand(cli, { env: {} }));
      const pids = helperPids(pidFile);

      expect(output).toBe("[]\n");
      expect(pids).toHaveLength(1);
      expect(pids.filter(helperAlive)).toEqual([]);
    },
    10_000
  );
