import { expect, test } from "bun:test";
import { verdictsOf } from "./harness.testing.ts";

/** `quint test` 0.32.0 on a file whose first trace conforms; `code` is why the second failed. */
const output = (code: string) => `
  replays
    ok trace0_0::replayTest passed 1 test(s)
    1) trace1_0::replayTest failed after 1 test(s)

  1 passing (1136ms)
  1 failed

  1) trace1_0::replayTest:
       Error [${code}]: Expect condition does not hold true
        at /tmp/replays.qnt:20:20
        20:   run replayTest = init
    Use --seed=0xf60691b9e8048 --match=trace1_0::replayTest to repeat.
`;

const names = ["trace0_0::replayTest", "trace1_0::replayTest"];

const run = (code: string, exitCode: number | null = 1) => ({
  exitCode,
  stdout: output(code),
  stderr: "error: Tests failed",
});

test("a batch's traces keep their own verdicts", () => {
  expect(verdictsOf(names, run("QNT508"))).toEqual([true, false]);
});

test.each([
  ["fails for another reason than safety", names, run("QNT513")],
  ["never ran", [...names, "trace2_0::replayTest"], run("QNT508")],
  ["was cut short by the time limit", names, run("QNT508", null)],
  [
    "does not typecheck",
    names,
    { exitCode: 1, stdout: "", stderr: "error [QNT000]: typechecking failed" },
  ],
])("a trace that %s is an error, never a rejection", (_, asked, result) => {
  expect(() => verdictsOf(asked, result)).toThrow("did not replay");
});
