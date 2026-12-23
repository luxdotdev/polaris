import { describe, expect, test } from "bun:test";
import { PROGRESS_MARKER } from "./marker.ts";
import { initialProgress, observe, signalReport, stallReport } from "./stall.ts";

const after = (...lines: ReadonlyArray<string>) => lines.reduce(observe, initialProgress);

const start = (file: string) => `${PROGRESS_MARKER}start ${file}`;

const end = (file: string) => `${PROGRESS_MARKER}end ${file}`;

describe("a stalled run's report", () => {
  test.each([
    ["before any output", [], "before the first test file reported"],
    [
      "in a file, named by bun's header, with its last result",
      ["a.test.ts:", "(pass) adds", "", "b.test.ts:", "(pass) first [1.00ms]"],
      "b.test.ts\n  last result: (pass) first [1.00ms]",
    ],
    [
      "in a file, named by GitHub's grouped header",
      ["::group::sub/b.slow.test.tsx:", "(skip) first"],
      "sub/b.slow.test.tsx\n  last result: (skip) first",
    ],
    [
      "in the one file still running, not the one that reported last",
      [
        start("hangs.test.ts"),
        start("done.test.ts"),
        "hangs.test.ts:",
        "(pass) first",
        "done.test.ts:",
        "(pass) last",
        end("done.test.ts"),
      ],
      "hangs.test.ts\n  last result: (pass) first",
    ],
    [
      "in several files still running",
      [start("a.test.ts"), start("b.test.ts"), "b.test.ts:", "(fail) no"],
      "2 files still running:\n- a.test.ts\n- b.test.ts\n  last result: (fail) no",
    ],
    [
      "between files, naming the last four that ended",
      ["1", "2", "3", "4", "5"].flatMap((n) => [start(`${n}.test.ts`), end(`${n}.test.ts`)]),
      "no running test file, after: 2.test.ts, 3.test.ts, 4.test.ts, 5.test.ts",
    ],
  ])("%s", (_, lines, where) => {
    expect(stallReport(after(...lines), 7)).toBe(`bun test stalled: no output for 7s, in ${where}`);
  });
});

describe("a killed run's report", () => {
  test.each([
    ["before any output", [], "before the first test file reported"],
    [
      "in the file still running",
      [start("b.test.ts"), "b.test.ts:", "(pass) first"],
      "last in b.test.ts\n  last result: (pass) first",
    ],
    ["after the last file ended", [start("a.test.ts"), end("a.test.ts")], "last in a.test.ts"],
  ])("%s", (_, lines, where) => {
    expect(signalReport(after(...lines), "SIGKILL")).toBe(
      `bun test was killed by SIGKILL, ${where}`
    );
  });
});
