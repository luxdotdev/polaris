import { expect, test } from "bun:test";
import { join } from "node:path";
import { budgetReport } from "./budget.ts";

const PACKAGE = join(import.meta.dir, "../../packages/example");

const report = (files: Record<string, number>) =>
  budgetReport(JSON.stringify({ version: 1, files }), PACKAGE);

test("the report lists the fast files over 2 s, slowest first, and never a slow-tier file", () => {
  const files = {
    "src/at.test.ts": 2000,
    "src/over.test.ts": 2200,
    "src/worst.test.tsx": 12_340,
    "src/exempt.slow.test.ts": 9000,
  };

  const head =
    "2 fast-tier test file(s) over the 2.0 s budget; speed them up or rename them *.slow.test.ts:";

  expect(report(files)).toEqual({
    text: [
      head,
      "   12.3 s  packages/example/src/worst.test.tsx",
      "    2.2 s  packages/example/src/over.test.ts",
    ].join("\n"),
    markdown: [
      `### ${head}`,
      "",
      "| File | Time |",
      "| --- | ---: |",
      "| `packages/example/src/worst.test.tsx` | 12.3 s |",
      "| `packages/example/src/over.test.ts` | 2.2 s |",
      "",
    ].join("\n"),
  });
});

test("there is no report when every fast file keeps to the budget", () => {
  expect(report({ "a.test.ts": 2000, "b.slow.test.ts": 60_000 })).toBeNull();
});
