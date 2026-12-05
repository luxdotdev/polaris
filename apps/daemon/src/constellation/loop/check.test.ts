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
import {
  checkCommand,
  countOpen,
  LoopChecks,
  readLoop,
  unhooked,
  type LoopCheckService,
} from "./check.ts";
import { metBy } from "./model.ts";
import { startLoopCommand } from "./process.ts";
import { groupTest, shell } from "./shell.testing.ts";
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
  process.env.POLARIS_LOOP_TEST_SECRET = "hunter2";

  try {
    const reading = await read(
      shell(
        'test -z "$POLARIS_LOOP_TEST_SECRET" && test -n "$PATH"',
        "if defined POLARIS_LOOP_TEST_SECRET (exit 1) else if not defined PATH (exit 2) else (exit 0)"
      )
    );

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

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);

    return true;
  } catch {
    return false;
  }
};

groupTest(
  "a run's end holds against a descendant that left the group and keeps the pipe open",
  async () => {
    const pidFile = join(dir, "escaped.pid");

    // The child takes its own session, so the group's signal misses it, and inherits stdout.
    const escape = `perl -MPOSIX -e 'if (fork == 0) { setsid(); open(my $f, ">", "$ARGV[0].tmp"); print $f $$; close $f; rename "$ARGV[0].tmp", $ARGV[0]; sleep 30; exit } sleep 30' ${pidFile}`;
    let stopped = Number.POSITIVE_INFINITY;

    // The run ends once the child has left the group: a fixed deadline could beat its setsid.
    const start: typeof startLoopCommand = (input) => {
      const run = startLoopCommand(input);

      if ("failed" in run) return run;

      const release = async () => {
        await run.release();

        for (let i = 0; i < 500 && !(await Bun.file(pidFile).exists()); i += 1) await Bun.sleep(10);
        stopped = performance.now();
        void run.stop();
      };

      return { ...run, release };
    };

    const reading = await read(escape, "auto", { start });

    expect(reading).toMatchObject({ exitCode: null, summary: "it was stopped" });
    expect(performance.now() - stopped).toBeLessThan(2000);

    const escaped = Number(await Bun.file(pidFile).text());

    expect(escaped).toBeGreaterThan(1);

    for (let i = 0; i < 100 && alive(escaped); i += 1) await Bun.sleep(10);
    expect(alive(escaped)).toBe(false);
  }
);

test("a command's exit is read at once though a descendant still holds its pipe", async () => {
  const began = performance.now();

  const reading = await read(
    shell("(sleep 30 &) ; echo '3 errors'; exit 1", "start /b sleep 30&echo 3 errors&exit 1")
  );

  expect(reading).toMatchObject({ exitCode: 1, summary: "3 errors" });
  expect(performance.now() - began).toBeLessThan(2000);
});

test.each([
  [
    "the Lead left auto",
    "supervised",
    true,
    "the lead's permission mode is supervised; it runs in auto or full-access",
  ],
  ["Trust was withdrawn", "auto", false, "the workspace is not trusted on this host"],
] as const)(
  "while the checkout was prepared %s: the command does not run",
  async (_, mode, trust, summary) => {
    const marker = join(dir, `ran-late-${mode}`);
    const graph = graphWith(ExitCondition.cases.Command.make({ command: `touch ${marker}` }));
    let prepared = false;

    const check = await Effect.runPromise(
      checkCommand(
        graph,
        `touch ${marker}`,
        { cwd: dir, permissionMode: "auto" },
        // What the fold says once the checkout is ready: the Lead as it is by then.
        { ...unhooked(undefined), lead: Effect.succeed({ cwd: dir, permissionMode: mode }) }
      ).pipe(
        Effect.provideService(
          LoopChecks,
          host({
            trusted: () => Effect.sync(() => !prepared || trust),
            checkout: () => Effect.sync(() => ((prepared = true), dir)),
          })
        )
      )
    );

    expect(check).toMatchObject({
      kind: "read",
      reading: { exitCode: null, summary },
    });
    expect(await Bun.file(marker).exists()).toBe(false);
  }
);

test("a run whose checkout head moved under it reads nothing", async () => {
  const graph = graphWith(ExitCondition.cases.Command.make({ command: "true" }));
  let reads = 0;

  const check = await Effect.runPromise(
    checkCommand(
      graph,
      "true",
      { cwd: dir, permissionMode: "auto" },
      unhooked({
        cwd: dir,
        permissionMode: "auto",
      })
    ).pipe(
      Effect.provideService(
        LoopChecks,
        host({ head: () => Effect.sync(() => `head-${(reads += 1)}`) })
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
