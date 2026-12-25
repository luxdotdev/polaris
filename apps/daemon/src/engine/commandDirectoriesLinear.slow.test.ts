import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { LINEAR_CASES } from "./commandDirectoriesLinear.runner.testing.ts";

// No stopwatch or ratio: over 1 MiB linear work takes a second or two, and a quadratic pattern minutes.
const HANG_GUARD_MS = 60_000;

const runner = fileURLToPath(
  new URL("./commandDirectoriesLinear.runner.testing.ts", import.meta.url)
);

test(
  "a long command's directories are read in linear time, whatever repeats in it",
  async () => {
    const child = Bun.spawn([process.execPath, runner], {
      stdout: "pipe",
      stderr: "pipe",
      timeout: HANG_GUARD_MS,
      killSignal: "SIGKILL",
    });

    const [out, err, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);

    const started = out.trimEnd().split("\n");

    expect(code, `stopped in ${started.at(-1)} (${child.signalCode}): ${err}`).toBe(0);
    expect(started.length).toBe(LINEAR_CASES.length);
  },
  HANG_GUARD_MS + 10_000
);
