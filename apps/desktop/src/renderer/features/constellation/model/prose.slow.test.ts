import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { PROSE_LINEAR_CASES } from "./proseLinear.testing.ts";

// No stopwatch: 2M characters take under a second in linear time and many minutes in quadratic.
const HANG_GUARD_MS = 120_000;

const runner = fileURLToPath(new URL("./prose.runner.testing.ts", import.meta.url));

test(
  "proseParts splits every quadratic-risk shape of 2M characters without hitting the hang guard",
  async () => {
    const child = Bun.spawn([process.execPath, runner], {
      stdout: "pipe",
      stderr: "pipe",
      timeout: HANG_GUARD_MS,
      killSignal: "SIGKILL",
    });

    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);

    const reached = stdout.trim().split("\n");

    expect(
      exitCode,
      `hung or failed on "${reached.at(-1)}" (signal=${child.signalCode}, stderr=${stderr})`
    ).toBe(0);
    expect(reached).toEqual(PROSE_LINEAR_CASES.map(([name]) => name));
  },
  HANG_GUARD_MS + 10_000
);
