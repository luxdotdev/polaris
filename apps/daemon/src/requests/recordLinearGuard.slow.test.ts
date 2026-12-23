import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { RECORD_LINEAR_CASES } from "./recordLinearGuard.runner.testing.ts";

// PR-lane slowdown guard: no stopwatch or ratio. Linear work finishes in <1 s while a
// quadratic or catastrophic-backtracking regression hits the hang guard and is killed.
const HANG_GUARD_MS = 60_000;

const runner = fileURLToPath(new URL("./recordLinearGuard.runner.testing.ts", import.meta.url));

const readLines = async (
  stream: ReadableStream<Uint8Array>,
  onLine: (line: string) => void
): Promise<void> => {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let rest = "";

  for (;;) {
    const { done, value } = await reader.read();

    if (done) break;
    rest += decoder.decode(value, { stream: true });
    const lines = rest.split("\n");
    rest = lines.pop() ?? "";

    for (const line of lines) if (line !== "") onLine(line);
  }

  rest += decoder.decode();

  if (rest !== "") onLine(rest);
};

test(
  "masker completes escape-heavy and long decoded inputs without hitting the hang guard",
  async () => {
    const child = Bun.spawn([process.execPath, runner], {
      stdout: "pipe",
      stderr: "pipe",
      timeout: HANG_GUARD_MS,
      killSignal: "SIGKILL",
    });

    let currentCase = "(startup)";
    let completed = 0;

    const readingOut = readLines(child.stdout, (line) => {
      currentCase = line;
      completed++;
    });

    const readingErr = new Response(child.stderr).text();
    const exitCode = await child.exited;
    const [, stderr] = await Promise.all([readingOut, readingErr]);

    expect(
      exitCode,
      `masker hung or failed on "${currentCase}" (exit=${exitCode}, signal=${child.signalCode}, stderr=${stderr})`
    ).toBe(0);
    expect(completed).toBe(RECORD_LINEAR_CASES.length);
  },
  HANG_GUARD_MS + 10_000
);
