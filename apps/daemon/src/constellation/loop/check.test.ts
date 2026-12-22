import { afterAll, expect, mock, test } from "bun:test";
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
import {
  checkCommand,
  countOpen,
  LoopChecks,
  readLoop,
  unhooked,
  type LoopCheckService,
} from "./check.ts";
import { metBy } from "./model.ts";
import { startLoopCommand, type LoopCommandRun, type LoopProcessHost } from "./process.ts";
import { shell } from "./shell.testing.ts";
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
  checkout: () => Effect.succeed(dir),
  head: () => Effect.succeed("head"),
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
  const command = shell(
    'pwd; echo "Found 12 errors in 3 files"; exit 2',
    "cd&echo Found 12 errors in 3 files&exit 2"
  );

  expect(await read(command)).toEqual(
    LoopReading.cases.Command.make({ command, exitCode: 2, summary: "12 errors", count: 12 })
  );
  expect(await read(shell("pwd; exit 1", "cd&exit 1"))).toMatchObject({
    summary: `exit 1: ${dir}`,
  });
});

test("a command sees the allowlisted environment, never the Daemon's own secrets", async () => {
  const environment = { ...process.env, POLARIS_LOOP_TEST_SECRET: "fixture-secret" };

  const reading = await read(
    shell(
      'test -z "$POLARIS_LOOP_TEST_SECRET" && test -n "$PATH"',
      "if defined POLARIS_LOOP_TEST_SECRET (exit 1) else if not defined PATH (exit 2) else (exit 0)"
    ),
    "auto",
    { start: (input) => startLoopCommand(input, { environment }) }
  );

  expect(reading).toMatchObject({ exitCode: 0, summary: "passed" });
});

const passed = (): LoopCommandRun => ({
  pid: 40,
  pgid: 40,
  started: "root",
  boot: "boot",
  release: async () => {},
  result: Promise.resolve({ exitCode: 0, output: "", reason: null }),
  stop: async () => {},
});

test.each([
  ["plan", "the lead's permission mode is plan; it runs in auto or full-access"],
  ["supervised", "the lead's permission mode is supervised; it runs in auto or full-access"],
  ["auto-edits", "the lead's permission mode is auto-edits; it runs in auto or full-access"],
] as const)("under %s the command is recorded as not run", async (mode, summary) => {
  const start = mock(passed);
  const reading = await read("check", mode, { start });

  expect(start).not.toHaveBeenCalled();
  expect(reading).toMatchObject({ exitCode: null, summary });
});

test("full-access runs it; a missing checkout or a timeout is a check that did not run", async () => {
  const start = mock(passed);

  expect(await read("check", "full-access", { start })).toMatchObject({ exitCode: 0 });
  expect(start).toHaveBeenCalledTimes(1);

  expect(
    await read("check", "auto", {
      start,
      checkout: () => Effect.fail("The lead branch main no longer exists"),
    })
  ).toMatchObject({ exitCode: null, summary: "The lead branch main no longer exists" });
  expect(start).toHaveBeenCalledTimes(1);

  const child = loopChild();
  const reading = read("check", "auto", { start: child.start, timeoutMs: 10_000 });
  const deadline = await child.deadline;

  expect(deadline.ms).toBe(10_000);
  deadline.fire();
  const timeout = await reading;

  expect(timeout).toMatchObject({ exitCode: null, summary: "it timed out after 10 s" });
  expect(metBy(ExitCondition.cases.Command.make({ command: "check" }), timeout!)).toBe(false);
  expect(child.killed).toEqual(["group:40", "process:41"]);
});

const loopChild = (output = "") => {
  const exited = Promise.withResolvers<number>();
  const released = Promise.withResolvers<LoopCommandRun>();
  const deadline = Promise.withResolvers<{ fire: () => void; ms: number }>();
  const draining = Promise.withResolvers<void>();
  const drain = Promise.withResolvers<void>();
  const canceled = mock(() => {});
  const killed: string[] = [];

  const host: LoopProcessHost = {
    boot: () => "boot",
    state: (pid) => ({ kind: "alive", started: `start-${pid}` }),
    scan: async (tracked) => {
      tracked.set(41, "start-41");
    },
    killGroup: async (pid) => {
      killed.push(`group:${pid}`);
      exited.resolve(137);
    },
    kill: (pid) => {
      killed.push(`process:${pid}`);
    },
  };

  const start: typeof startLoopCommand = (input) => {
    const run = startLoopCommand(input, {
      host,
      drain: () => {
        draining.resolve();

        return drain.promise;
      },
      deadline: (fire, ms) => {
        deadline.resolve({ fire, ms });

        return () => {};
      },
      spawn: () => ({
        pid: 40,
        exited: exited.promise,
        stdin: { write: () => 1, end: () => 0 },
        stdout: new ReadableStream<Uint8Array<ArrayBuffer>>({
          start: (controller) => controller.enqueue(new TextEncoder().encode(output)),
          cancel: canceled,
        }),
        stderr: new ReadableStream<Uint8Array<ArrayBuffer>>({
          start: (controller) => controller.close(),
        }),
      }),
    });

    if ("failed" in run) return run;

    return {
      ...run,
      release: async () => {
        await run.release();
        released.resolve(run);
      },
    };
  };

  return {
    start,
    released: released.promise,
    exited,
    drain,
    draining: draining.promise,
    canceled,
    killed,
    deadline: deadline.promise,
  };
};

test("a run's end holds against a descendant that left the group and keeps the pipe open", async () => {
  const child = loopChild();
  const reading = read("check", "auto", { start: child.start });
  const run = await child.released;

  await run.stop();
  expect(await reading).toMatchObject({ exitCode: null, summary: "it was stopped" });
  expect(child.killed).toEqual(["group:40", "process:41"]);
  expect(child.canceled).toHaveBeenCalledTimes(1);
});

test("a command's exit is read at once though a descendant still holds its pipe", async () => {
  const child = loopChild("3 errors\n");
  const reading = read("check", "auto", { start: child.start });
  await child.released;
  child.exited.resolve(1);
  await child.draining;

  expect(child.canceled).not.toHaveBeenCalled();
  child.drain.resolve();
  expect(await reading).toMatchObject({ exitCode: 1, summary: "3 errors" });
  expect(child.canceled).toHaveBeenCalledTimes(1);
});

test("a Lead that left auto while the checkout was prepared: the command does not run", async () => {
  const start = mock(passed);
  const graph = graphWith(ExitCondition.cases.Command.make({ command: "check" }));

  const check = await Effect.runPromise(
    checkCommand(
      graph,
      "check",
      { cwd: dir, permissionMode: "auto" },
      // What the fold says once the checkout is ready: the Lead as it is by then.
      { ...unhooked(undefined), lead: Effect.succeed({ cwd: dir, permissionMode: "supervised" }) }
    ).pipe(Effect.provideService(LoopChecks, host({ start })))
  );

  expect(start).not.toHaveBeenCalled();
  expect(check).toMatchObject({
    kind: "read",
    reading: {
      exitCode: null,
      summary: "the lead's permission mode is supervised; it runs in auto or full-access",
    },
  });
});

test("a run whose checkout head moved under it reads nothing", async () => {
  const graph = graphWith(ExitCondition.cases.Command.make({ command: "check" }));
  let reads = 0;

  const check = await Effect.runPromise(
    checkCommand(
      graph,
      "check",
      { cwd: dir, permissionMode: "auto" },
      unhooked({
        cwd: dir,
        permissionMode: "auto",
      })
    ).pipe(
      Effect.provideService(
        LoopChecks,
        host({ start: passed, head: () => Effect.sync(() => `head-${(reads += 1)}`) })
      )
    )
  );

  expect(check).toEqual({ kind: "moved" });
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
      remaining: [],
      remainingTotal: 0,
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
