import { expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { redactCommand, redactText, redactUrls, redactWith, tokensWith } from "./index.ts";
import { expectLinear } from "./linear.testing.ts";
import { GUARD_RUNS } from "./linearGuard.runner.testing.ts";
import { key } from "./pairs.ts";
import { type RuleInput, ruleInputs, ruleText, ruleWords } from "./ruleWords.testing.ts";

// V-241 / ENG-1443 PR-lane guard: no stopwatch or ratio. At 1 MiB, linear work on one input takes
// a few seconds at most while a quadratic regex takes minutes and hits the hang guard.
const HANG_GUARD_MS = 60_000;

const ALL_CASES_MS = 600_000;

// The watchdog kills a run that is silent for 300 s; all the inputs in one test took 240 s in CI.
const PART_SIZE = 30;

const parts = Array.from({ length: Math.ceil(GUARD_RUNS.length / PART_SIZE) }, (_, part) => ({
  from: part * PART_SIZE,
  to: Math.min((part + 1) * PART_SIZE, GUARD_RUNS.length),
}));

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

test.each(parts)(
  "the redactor completes quadratic-risk shapes $from to $to without hitting the hang guard (V-241)",
  async ({ from, to }) => {
    const child = Bun.spawn([process.execPath, runner, String(from), String(to)], {
      stdout: "pipe",
      stderr: "pipe",
    });

    const hangGuard = setTimeout(() => child.kill("SIGKILL"), HANG_GUARD_MS);

    let currentCase = "(startup)";
    let completed = 0;

    const readingOut = readLines(child.stdout, (line) => {
      currentCase = line;
      completed++;
      hangGuard.refresh();
    });

    const readingErr = new Response(child.stderr).text();
    const exitCode = await child.exited;
    clearTimeout(hangGuard);
    const [, stderr] = await Promise.all([readingOut, readingErr]);

    expect(
      exitCode,
      `the redactor hung or failed on "${currentCase}" (exit=${exitCode}, signal=${child.signalCode}, stderr=${stderr})`
    ).toBe(0);
    expect(completed).toBe(to - from);
  },
  ALL_CASES_MS
);

const SCREEN_SIZE = 16 * 1024;

// Linear work at this size takes under 10 ms; the quadratic Oracle rule took over 100 (V-557).
const SUSPECT_MS = 25;

const CONFIRM_SIZE = 40 * 1024;

// The ratio finds a quadratic rule, so these tests' time limit only has to outlast a slow runner.
const expectRuleLinear = (input: RuleInput, run: (text: string) => void) => {
  const text = ruleText(input, SCREEN_SIZE);
  const started = performance.now();

  run(text);

  // A slow run may only be a busy machine: the ratio of two sizes decides.
  if (performance.now() - started > SUSPECT_MS) {
    expectLinear((size) => ruleText(input, size), run, CONFIRM_SIZE);
  }
};

test(
  "redactText stays linear on every word of every rule, repeated in each way it is written (V-557)",
  () => {
    for (const input of ruleInputs()) expectRuleLinear(input, redactText);
  },
  ALL_CASES_MS
);

test(
  "redactCommand stays linear on the same words (V-547)",
  () => {
    for (const input of ruleInputs()) expectRuleLinear(input, redactCommand);
  },
  ALL_CASES_MS
);

test(
  "redactUrls stays linear on a URL that holds the same words",
  () => {
    const urls = ruleInputs([...ruleWords(), ["\\"]]);

    for (const { head, unit } of urls) {
      expectRuleLinear({ head: `https://x.test/${head.trim()}`, unit: unit.trim() }, redactUrls);
    }
  },
  ALL_CASES_MS
);

test(
  "the words of a rule are enough to find that it is quadratic (V-557)",
  () => {
    const rule = String.raw`\b(?:toolone|tooltwo)(?:[^\S\r\n]+-\w{1,16})*[^\S\r\n]+\w+\/`;
    const inputs = ruleInputs(ruleWords([`export const rule =\n  /${rule}/;`]));
    const tokens = tokensWith(`${rule}|${key.source}`);

    expect(() => {
      for (const input of inputs) expectRuleLinear(input, (text) => redactWith(text, tokens));
    }).toThrow("chars");
  },
  ALL_CASES_MS
);
