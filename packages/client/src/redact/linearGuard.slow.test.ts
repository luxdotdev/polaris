import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { REDACT_LINEAR_CASES } from "./linear.testing.ts";

// V-241 / ENG-1443 PR-lane guard: no stopwatch or ratio. At 2 MiB, linear work across all the
// inputs takes a few seconds while a quadratic regex takes many minutes and hits the hang guard.
const HANG_GUARD_MS = 120_000;

const runner = fileURLToPath(new URL("./linearGuard.runner.testing.ts", import.meta.url));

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
  "redactText completes every quadratic-risk shape without hitting the hang guard (V-241)",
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
      `redactText hung or failed on "${currentCase}" (exit=${exitCode}, signal=${child.signalCode}, stderr=${stderr})`
    ).toBe(0);
    expect(completed).toBe(REDACT_LINEAR_CASES.length);
  },
  HANG_GUARD_MS + 10_000
);
