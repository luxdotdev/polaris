import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

const runner = fileURLToPath(new URL("./textViews.bounds.runner.testing.ts", import.meta.url));

const HANG_GUARD_MS = 120_000;

test.concurrent.each(["live", "send", "stream"])(
  "the %s redaction finishes on every large input (V-298)",
  async (view) => {
    const child = Bun.spawn([process.execPath, runner, view], {
      stdout: "pipe",
      stderr: "pipe",
      timeout: HANG_GUARD_MS,
      killSignal: "SIGKILL",
    });

    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);

    const last = stdout.trimEnd().split("\n").at(-1);
    expect(code, `Redaction child stopped at ${last ?? "startup"}: ${stderr}`).toBe(0);
    expect(last).toBe(`All inputs finished: ${view}`);
  },
  HANG_GUARD_MS + 10_000
);
