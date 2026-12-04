import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CountSource,
  ExitCondition,
  LoopReading,
  type PermissionMode,
  TaskId,
} from "@polaris/protocol";
import { Effect } from "effect";
import { planned } from "../../engine/constellation.testing.ts";
import { TaskDefinition } from "@polaris/protocol";
import { countOpen, LoopChecks, readLoop, type LoopCheckService } from "./check.ts";
import { metBy } from "./model.ts";
import { summarize } from "./summary.ts";

const dir = realpathSync(mkdtempSync(join(tmpdir(), "polaris-loop-")));

afterAll(() => rmSync(dir, { recursive: true, force: true }));

const L = TaskId.make("L");

const graphWith = (until: ExitCondition) =>
  planned([
    new TaskDefinition({ id: L, title: "L", brief: "", kind: "task", loop: { until, cap: 3 } }),
    new TaskDefinition({
      id: TaskId.make("C1"),
      title: "C1",
      brief: "Run",
      kind: "task",
      parent: L,
    }),
  ]).graph;

const host = (patch: Partial<LoopCheckService> = {}): LoopCheckService => ({
  trusted: () => Effect.succeed(true),
  checkout: () => Effect.succeed(dir),
  count: () => Effect.succeed(null),
  timeoutMs: 10_000,
  ...patch,
});

const read = (
  command: string,
  mode: PermissionMode = "auto",
  patch: Partial<LoopCheckService> = {}
) => {
  const graph = graphWith(ExitCondition.cases.Command.make({ command }));

  return Effect.runPromise(
    readLoop(graph, graph.loops[0]!, { cwd: dir, permissionMode: mode }).pipe(
      Effect.provideService(LoopChecks, host(patch))
    )
  );
};

test("a command runs in the Loop's checkout and its reading keeps the exact text that ran", async () => {
  const reading = await read('pwd; echo "Found 12 errors in 3 files"; exit 2');

  expect(reading).toEqual(
    LoopReading.cases.Command.make({
      command: 'pwd; echo "Found 12 errors in 3 files"; exit 2',
      exitCode: 2,
      summary: "12 errors",
      count: 12,
    })
  );
  expect(await read("pwd; exit 1")).toMatchObject({ summary: `exit 1: ${dir}` });
});

test("a command sees the allowlisted environment, never the Daemon's own secrets", async () => {
  process.env.POLARIS_LOOP_TEST_SECRET = "hunter2";

  try {
    const reading = await read('test -z "$POLARIS_LOOP_TEST_SECRET" && test -n "$PATH"');
    expect(reading).toMatchObject({ exitCode: 0, summary: "passed" });
  } finally {
    delete process.env.POLARIS_LOOP_TEST_SECRET;
  }
});

test.each([
  ["plan", "the lead's permission mode is plan; it runs in auto or full-access"],
  ["supervised", "the lead's permission mode is supervised; it runs in auto or full-access"],
  ["auto-edits", "the lead's permission mode is auto-edits; it runs in auto or full-access"],
] as const)("under %s the command is recorded as not run", async (mode, summary) => {
  const marker = join(dir, `ran-${mode}`);
  const reading = await read(`touch ${marker}`, mode);

  expect(reading).toMatchObject({ exitCode: null, summary });
  expect(await Bun.file(marker).exists()).toBe(false);
});

test("an untrusted Workspace's command never runs, whatever the Lead's permission mode", async () => {
  const marker = join(dir, "ran-untrusted");

  const reading = await read(`touch ${marker}`, "full-access", {
    trusted: () => Effect.succeed(false),
  });

  expect(reading).toMatchObject({
    exitCode: null,
    summary: "the workspace is not trusted on this host",
  });
  expect(await Bun.file(marker).exists()).toBe(false);
});

test("full-access runs it; a missing checkout or a timeout is a check that did not run", async () => {
  expect(await read("true", "full-access")).toMatchObject({ exitCode: 0 });

  expect(
    await read("true", "auto", {
      checkout: () => Effect.fail("The lead branch main no longer exists"),
    })
  ).toMatchObject({ exitCode: null, summary: "The lead branch main no longer exists" });

  const slow = await read("sleep 30", "auto", { timeoutMs: 200 });
  expect(slow).toMatchObject({ exitCode: null, summary: "it timed out after 0 s" });
  // A reading with no exit code never meets the condition.
  expect(metBy(ExitCondition.cases.Command.make({ command: "sleep 30" }), slow!)).toBe(false);
});

test("a count reads open Vulnerabilities at or above the Severity", async () => {
  const of = CountSource.cases.OpenVulnerabilities.make({ severity: "high" });
  const graph = graphWith(ExitCondition.cases.Count.make({ of, atMost: 0 }));

  const store = [
    { severity: "critical", status: "open" },
    { severity: "high", status: "open" },
    { severity: "high", status: "fixed" },
    { severity: "high", status: "dismissed" },
    { severity: "medium", status: "open" },
  ] as const;

  const reading = await Effect.runPromise(
    readLoop(graph, graph.loops[0]!, undefined).pipe(
      Effect.provideService(
        LoopChecks,
        host({ count: (_, source) => Effect.succeed(countOpen(store, source)) })
      )
    )
  );

  expect(reading).toEqual(
    LoopReading.cases.Count.make({
      count: 2,
      breakdown: [
        { severity: "critical", count: 1 },
        { severity: "high", count: 1 },
      ],
      summary: null,
    })
  );

  const none = await Effect.runPromise(
    readLoop(graph, graph.loops[0]!, undefined).pipe(Effect.provideService(LoopChecks, host()))
  );

  expect(none).toMatchObject({ count: null, summary: "this host has no vulnerability store" });
});

test.each([
  ["✖ 31 problems (29 errors, 2 warnings)", 1, "29 errors", 29],
  ["Found 1,204 errors.", 1, "1204 errors", 1204],
  ["3 warnings\n", 0, "3 warnings", 3],
  ["\u001B[31m 4 fail\u001B[0m\n 120 pass", 1, "4 fail", 4],
  ["Found 0 warnings and 0 errors.", 0, "0 errors", 0],
  ["all good", 0, "passed", null],
  ["", 137, "exit 137", null],
  ["error: script failed\n", 1, "exit 1: error: script failed", null],
])("summarize(%j, %i) reads %j", (output, exitCode, summary, count) => {
  expect(summarize(output, exitCode)).toEqual({ summary, count });
});
