import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { discoverTearFiles, runTear } from "./tear.ts";

let dir = "";

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "polaris-tear-regressions-")));
  symlinkSync(
    resolve(import.meta.dir, "../../node_modules"),
    join(dir, "node_modules"),
    "junction"
  );
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A counter model; `bug` makes Reset forget a total over 3, `actions` are what it may choose. */
const writeModel = (bug: boolean, actions = "[add, reset]") =>
  writeFileSync(
    join(dir, "counter.tear.ts"),
    `import { assert, choice, host, test } from "@anomaly/tear/mbt";
     const counter = host({
       open: () => ({ total: 0 }),
       act: (app, action) => {
         if (action.op === "add") app.total += 1;
         else if (!(${bug} && app.total > 3)) app.total = 0;
         return { total: app.total };
       },
     });
     const add = choice({ op: "add" }, 3);
     const reset = choice({ op: "reset" });
     export default test({
       id: "counter",
       maxSteps: 10,
       hosts: { counter },
       state: () => ({ total: 0 }),
       choices: () => ${actions},
       act: (w, action) => {
         w.state.total = action.op === "add" ? w.state.total + 1 : 0;
         w.hosts.counter.send(action);
       },
       reply: (w, _sent, value) => assert(value.total === w.state.total, "total", ""),
     });`
  );

const commit = (json: string) => writeFileSync(join(dir, "counter.tear.regressions.json"), json);

/** Runs the model for `runs` trials at a seed; its exit code (or what it threw) and its output. */
const run = async (runs: number, seed = 1) => {
  const lines: Array<string> = [];
  const record = (line: string) => void lines.push(line);
  const spies = [spyOn(console, "log"), spyOn(console, "error")];

  for (const spy of spies) spy.mockImplementation(record);

  try {
    const code = await runTear({
      cwd: dir,
      files: ["counter.tear.ts"],
      env: { ...process.env, POLARIS_TEAR_RUNS: `${runs}`, POLARIS_TEAR_SEED: `${seed}` },
    });

    return { code, output: lines.join("\n") };
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
};

/** The entry a failing exploration prints, with its issue filled in. */
const findEntry = async () => {
  writeModel(true);
  const { code, output } = await run(200, 99);
  const entry = /^Regression entry for \S+counter\.tear\.regressions\.json: (.*)$/m.exec(output);

  expect(code).toBe(1);

  return (entry?.[1] ?? "").replace('"ENG-"', '"ENG-7"');
};

test("the entry a failing run prints, once committed, fails on the bug and passes without it", async () => {
  const entry = await findEntry();
  // One trial at this seed misses the bug, so only the entry can find it.
  expect((await run(1)).code).toBe(0);
  commit(`[${entry}]`);

  const failing = await run(1);
  expect(failing.code).toBe(1);
  expect(failing.output).toContain("tear regression ENG-7 failed");
  expect(failing.output).toContain("reproduced the failure");
  expect(failing.output).not.toContain("Regression entry for");

  writeModel(false);
  const fixed = await run(1);
  expect(fixed.code).toBe(0);
  expect(fixed.output).toContain("PASS test counter replay");
  expect(fixed.output.indexOf("counter replay")).toBeLessThan(fixed.output.indexOf("1/1 passed"));
}, 60_000);

test("a stale token fails even when the exploration passes", async () => {
  const entry = await findEntry();
  commit(`[${entry}]`);
  writeModel(false, "[add]");

  const { code, output } = await run(1);
  expect(output).toContain("1/1 passed");
  expect(output).toContain("tear regression ENG-7 failed");
  expect(output).toContain("stale token");
  expect(code).toBe(1);
}, 60_000);

test("a truncated token fails", async () => {
  writeModel(false);
  commit(`[${(await findEntry()).replace(/.{4}","issue/, '","issue')}]`);
  writeModel(false);

  const { code, output } = await run(1);
  expect(output).toContain("truncated or corrupted");
  expect(code).not.toBe(0);
}, 60_000);

test.each([
  ["not JSON", "{"],
  ["no entries", "[]"],
  ["no token", '[{"issue":"ENG-7"}]'],
  ["no issue number", '[{"token":"tpbt1_abc","issue":"ENG-"}]'],
  ["an unknown key", '[{"token":"tpbt1_abc","issue":"ENG-7","seed":1}]'],
])("a regressions file with %s fails before anything runs, naming the file", async (_, json) => {
  writeModel(false);
  commit(json);

  const failure = await run(1).then(
    () => "passed",
    (error: Error) => error.message
  );

  expect(failure).toContain(`${join(dir, "counter.tear.regressions.json")} is malformed`);
});

test("a regressions file with no model test beside it fails the discovery", () => {
  commit("[]");
  expect(() => discoverTearFiles(dir)).toThrow(
    /No model test replays .*counter\.tear\.regressions/
  );
  writeModel(false);
  expect(discoverTearFiles(dir)).toEqual(["counter.tear.ts"]);
});
