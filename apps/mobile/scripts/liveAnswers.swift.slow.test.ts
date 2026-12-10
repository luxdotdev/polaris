import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const swiftc = Bun.which("swiftc");

test.skipIf(swiftc === null)(
  "the native bridge lets each owning session's intent return independently",
  async () => {
    if (swiftc === null) return;
    const directory = mkdtempSync(join(tmpdir(), "polaris-live-answers-"));

    try {
      const driver = join(directory, "driver");

      const built = Bun.spawnSync([
        swiftc,
        "-o",
        driver,
        join(import.meta.dir, "../modules/polaris-live-activity/ios/LiveAnswers.swift"),
        join(import.meta.dir, "liveAnswersDriver/main.swift"),
      ]);

      if (built.exitCode !== 0) throw new Error(built.stderr.toString());
      const run = Bun.spawn([driver], { stderr: "inherit", signal: AbortSignal.timeout(5_000) });

      expect(await run.exited).toBe(0);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
  60_000
);
