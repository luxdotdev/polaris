import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const swiftc = Bun.which("swiftc");

/** Under LiveAnswers.waitSeconds (25 s), after which the waiters resume by themselves. */
const RUN_MS = 20_000;

let directory: string | null = null;

const driver = () => join(directory ?? "", "driver");

// A cold compile alone has taken a minute on a CI machine.
beforeAll(() => {
  if (swiftc === null) return;
  directory = mkdtempSync(join(tmpdir(), "polaris-live-answers-"));

  const built = Bun.spawnSync([
    swiftc,
    "-o",
    driver(),
    join(import.meta.dir, "../modules/polaris-live-activity/ios/LiveAnswers.swift"),
    join(import.meta.dir, "liveAnswersDriver/main.swift"),
  ]);

  if (built.exitCode !== 0) throw new Error(built.stderr.toString());
}, 300_000);

afterAll(() => {
  if (directory !== null) rmSync(directory, { recursive: true, force: true });
});

test.skipIf(swiftc === null)(
  "the native bridge lets each owning session's intent return independently",
  async () => {
    const run = Bun.spawn([driver()], { stderr: "inherit", signal: AbortSignal.timeout(RUN_MS) });

    expect(await run.exited).toBe(0);
  },
  RUN_MS + 10_000
);
