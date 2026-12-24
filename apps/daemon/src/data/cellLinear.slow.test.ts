import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { CELL_LINEAR_CASES } from "./cellLinear.runner.testing.ts";

// No stopwatch or ratio: over 512 KiB linear work takes seconds, and one quadratic pattern minutes.
const HANG_GUARD_MS = 60_000;

test(
  "scrubbing a cell stays linear on runs of blanks, quotes and credential words (V-524)",
  async () => {
    const child = Bun.spawn(
      [process.execPath, fileURLToPath(new URL("./cellLinear.runner.testing.ts", import.meta.url))],
      { stdout: "pipe", stderr: "pipe", timeout: HANG_GUARD_MS, killSignal: "SIGKILL" }
    );

    const [out, err, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);

    const started = out.trimEnd().split("\n");

    expect(code, `stopped in "${started.at(-1)}" (${child.signalCode}): ${err}`).toBe(0);
    expect(started.length).toBe(CELL_LINEAR_CASES.length);
  },
  HANG_GUARD_MS + 10_000
);
