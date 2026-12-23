import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import fc from "fast-check";
import { pbtAssert, regressionsFileOf } from "./pbt.ts";

let dir = "";

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "polaris-pbt-"));
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

const testFile = () => join(dir, "demo.model.test.ts");

const commit = (json: string) => writeFileSync(join(dir, "demo.model.regressions.json"), json);

/** What `run` throws (or null), and the entry it prints for committing. */
const outcome = async (run: () => Promise<void> | void) => {
  const spy = spyOn(console, "error").mockImplementation(() => {});

  try {
    const error = await Promise.resolve()
      .then(run)
      .then(
        () => null,
        (cause: Error) => cause.message
      );

    const printed = spy.mock.calls.map(([line]) => String(line));

    const entry = printed
      .map(
        (line) => /^Regression entry for \S+\.regressions\.json: (\{"seed".*\})$/.exec(line)?.[1]
      )
      .find(Boolean);

    return { error, entry: entry?.replace('"ENG-"', '"ENG-7"') };
  } finally {
    spy.mockRestore();
  }
};

const ONE_RUN = { numRuns: 1, seed: 2 };

const MANY_RUNS = { numRuns: 300, seed: 1740 };

/** Sums numbers; the bug drops the sum once it passes 100. */
const sums = (bug: boolean, params: fc.Parameters<[Array<number>]>, seen: Array<number[]> = []) =>
  pbtAssert(
    testFile(),
    fc.property(fc.array(fc.nat(50), { maxLength: 8 }), (numbers) => {
      seen.push(numbers);
      const total = numbers.reduce((sum, n) => sum + n, 0);
      expect(bug && total > 100 ? 0 : total).toBe(total);
    }),
    params
  );

interface Counter {
  value: number;
}

class Add implements fc.AsyncCommand<Counter, Counter> {
  constructor(readonly by: number) {}
  check = () => true;
  async run(model: Counter, real: Counter) {
    model.value += this.by;
    real.value += this.by;
    expect(real.value).toBe(model.value);
  }
  toString = () => `Add(${this.by})`;
}

/** Forgets to reset a counter above 20 when the bug is planted. */
class Reset implements fc.AsyncCommand<Counter, Counter> {
  constructor(readonly bug: boolean) {}
  check = (model: Readonly<Counter>) => model.value > 0;
  async run(model: Counter, real: Counter) {
    model.value = 0;

    if (!this.bug || real.value <= 20) real.value = 0;
    expect(real.value).toBe(0);
  }
  toString = () => "Reset";
}

const counters = (bug: boolean, params: { readonly numRuns: number; readonly seed: number }) =>
  pbtAssert(
    testFile(),
    fc.asyncProperty(
      fc.commands([fc.nat(9).map((by) => new Add(by)), fc.constant(new Reset(bug))], {
        maxCommands: 20,
      }),
      async (commands) => {
        const setup = () => ({ model: { value: 0 }, real: { value: 0 } });
        await fc.asyncModelRun(setup, commands);
      }
    ),
    params
  );

test.each([
  ["a property", sums],
  ["fc.commands", counters],
] as const)(
  "the entry a failing run of %s prints, once committed, fails on the bug and passes without it",
  async (_, run) => {
    const found = await outcome(() => run(true, MANY_RUNS));

    expect(found.error).toContain("Property failed");
    // One run at another seed explores nothing near the bug, so only the entry can find it.
    expect((await outcome(() => run(true, ONE_RUN))).error).toBeNull();

    commit(`[${found.entry}]`);

    expect((await outcome(() => run(true, ONE_RUN))).error).toMatch(
      /^demo\.model\.regressions\.json: ENG-7 \(seed 1740, path \d+\) fails\./
    );
    expect((await outcome(() => run(false, ONE_RUN))).error).toBeNull();
  }
);

test("a run replays each entry's one input before it explores", async () => {
  const { entry } = await outcome(() => sums(true, MANY_RUNS));
  const explored: Array<number[]> = [];
  sums(false, { numRuns: 5, seed: 1 }, explored);
  commit(`[${entry}]`);
  const seen: Array<number[]> = [];
  sums(false, { numRuns: 5, seed: 1 }, seen);

  expect(seen.slice(1)).toEqual(explored);
  expect(seen[0]!.reduce((sum, n) => sum + n, 0)).toBeGreaterThan(100);
});

test("examples count as runs, so an entry for one replays it", async () => {
  const examples: Array<[Array<number>]> = [[[1]], [[60, 60]]];
  const { entry } = await outcome(() => sums(true, { ...ONE_RUN, numRuns: 2, examples }));

  expect(entry).toContain('"path":"1"');
  commit(`[${entry}]`);

  expect((await outcome(() => sums(true, { ...ONE_RUN, examples }))).error).toContain("fails.");
  expect((await outcome(() => sums(false, { ...ONE_RUN, examples }))).error).toBeNull();
});

test("an entry whose generators changed is stale, even when what it now draws passes", async () => {
  const { entry } = await outcome(() => sums(true, MANY_RUNS));
  commit(`[${entry}]`);

  const { error } = await outcome(() =>
    pbtAssert(
      testFile(),
      fc.property(fc.nat(), () => {}),
      ONE_RUN
    )
  );

  expect(error).toContain("demo.model.regressions.json: ENG-7");
  expect(error).toContain("is stale: the test's generators changed");
});

test("an entry whose input a precondition now skips fails", async () => {
  const { entry } = await outcome(() => sums(true, MANY_RUNS));
  commit(`[${entry}]`);

  const { error } = await outcome(() =>
    pbtAssert(
      testFile(),
      fc.property(fc.array(fc.nat(50), { maxLength: 8 }), () => fc.pre(false)),
      ONE_RUN
    )
  );

  expect(error).toContain("ENG-7");
  expect(error).toContain("too many pre-condition failures");
});

test.each([
  ["not JSON", "{"],
  ["no entries", "[]"],
  ["no fingerprint", '[{"seed":1,"path":"2","issue":"ENG-7"}]'],
  ["a shrunk path", '[{"seed":1,"path":"2:0:1","case":"0123456789ab","issue":"ENG-7"}]'],
  ["no issue number", '[{"seed":1,"path":"2","case":"0123456789ab","issue":"ENG-"}]'],
  ["an unknown key", '[{"seed":1,"path":"2","case":"0123456789ab","issue":"ENG-7","x":1}]'],
])("a regressions file with %s fails, naming the file", async (_, json) => {
  commit(json);

  const { error } = await outcome(() => sums(false, ONE_RUN));

  expect(error).toContain(`${join(dir, "demo.model.regressions.json")} is malformed`);
});

test("every regressions file in the repository is one a test replays", () => {
  const root = resolve(import.meta.dir, "../../../..");

  const listed = Bun.spawnSync(
    ["git", "ls-files", "-co", "--exclude-standard", "--", "*.regressions.json"],
    { cwd: root }
  );

  expect(listed.exitCode).toBe(0);

  // Tear's are replayed, and checked the same way, by tooling/test/tear.ts.
  const files = listed.stdout
    .toString()
    .split("\n")
    .filter((file) => file !== "" && !file.endsWith(".tear.regressions.json"));

  const unread = files.filter((file) => {
    const owner = join(root, file.replace(/\.regressions\.json$/, ".test.ts"));

    return (
      regressionsFileOf(owner) !== join(root, file) ||
      !existsSync(owner) ||
      !/pbtAssert\(\s*import\.meta\.path/.test(readFileSync(owner, "utf8"))
    );
  });

  expect(unread).toEqual([]);
});
