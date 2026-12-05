import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ExitCondition, type LoopCheckProcess, TaskDefinition, TaskId } from "@polaris/protocol";
import { Effect, Fiber } from "effect";
import { planned } from "../../engine/constellation.testing.ts";
import { checkCommand, type CommandHooks, LoopChecks, unhooked } from "./check.ts";
import {
  liveLoopProcessHost,
  type LoopProcessHost,
  settleLoopRun,
  startedOf,
  startLoopCommand,
} from "./process.ts";

const dir = realpathSync(mkdtempSync(join(tmpdir(), "polaris-loop-record-")));

afterAll(() => rmSync(dir, { recursive: true, force: true }));

const L = TaskId.make("L");

const LEAD = { cwd: dir, permissionMode: "auto" } as const;

const graph = planned([
  new TaskDefinition({
    id: L,
    title: "L",
    brief: "",
    kind: "task",
    loop: { until: ExitCondition.cases.Command.make({ command: "true" }), cap: 3 },
  }),
  new TaskDefinition({ id: TaskId.make("C1"), title: "C1", brief: "Run", kind: "task", parent: L }),
]).graph;

/** Runs `command` as a check would, with `hooks` standing for the event log. */
const check = <E>(
  command: string,
  hooks: Partial<CommandHooks<E>>,
  start: typeof startLoopCommand = startLoopCommand
) =>
  checkCommand(graph, command, LEAD, { ...unhooked(LEAD), ...hooks }).pipe(
    Effect.provideService(LoopChecks, {
      trusted: () => Effect.succeed(true),
      checkout: () => Effect.succeed(dir),
      head: () => Effect.succeed("head"),
      count: () => Effect.succeed(null),
      timeoutMs: 10_000,
      start,
    })
  );

/** Long enough for a command that was wrongly let run to leave its marker. */
const settle = () => Bun.sleep(50);

const gone = async (pid: number) => {
  for (let tries = 0; tries < 100 && startedOf(pid) !== null; tries += 1) await Bun.sleep(20);

  return startedOf(pid) === null;
};

/** How many processes on this Host carry `text` in their command line. */
const spawnedWith = (text: string) =>
  Bun.spawnSync(["pgrep", "-f", text]).stdout.toString().split("\n").filter(Boolean).length;

describe("a run is recorded before anything is spawned", () => {
  test.each([
    ["refused", (): Effect.Effect<boolean, string> => Effect.succeed(false)],
    ["that fails", (): Effect.Effect<boolean, string> => Effect.fail("the store is closed")],
    ["interrupted before it commits", (): Effect.Effect<boolean, string> => Effect.never],
  ])("a record %s spawns nothing", async (name, record) => {
    const marker = join(dir, `unrecorded-${name.length}`);
    const during: Array<number> = [];

    await Effect.runPromise(
      Effect.gen(function* () {
        const running = yield* Effect.forkChild(
          check(`touch ${marker}`, {
            starting: () =>
              Effect.sync(() => during.push(spawnedWith(marker))).pipe(Effect.andThen(record())),
          })
        );

        yield* Effect.promise(settle);
        yield* Fiber.interrupt(running);
      })
    );

    await settle();
    // No process, held or running, while the record was being made or after it was not.
    expect(during).toEqual([0]);
    expect(spawnedWith(marker)).toBe(0);
    expect(existsSync(marker)).toBe(false);
  });
});

describe("a run's process is recorded before its command runs", () => {
  test("the command waits for the record, then runs and is read", async () => {
    const marker = join(dir, "ordered");

    const seen: Array<{ held: number; ran: boolean; alive: boolean; boot: string }> = [];

    const outcome = await Effect.runPromise(
      check(`touch ${marker}`, {
        spawned: (process) =>
          Effect.promise(async () => {
            await settle();
            seen.push({
              held: spawnedWith(marker),
              ran: existsSync(marker),
              alive: startedOf(process.pid) === process.started,
              boot: process.boot,
            });

            return true;
          }),
      })
    );

    // While its record was being committed the process existed and had run nothing.
    expect(seen).toEqual([
      {
        held: 1,
        ran: false,
        alive: true,
        boot: liveLoopProcessHost.boot() ?? "unreadable",
      },
    ]);
    expect(outcome).toMatchObject({ kind: "read", reading: { exitCode: 0 } });
    expect(existsSync(marker)).toBe(true);
  });

  test.each([
    ["that is refused", (): Effect.Effect<boolean, string> => Effect.succeed(false)],
    ["that fails", (): Effect.Effect<boolean, string> => Effect.fail("the store is closed")],
    ["interrupted", (): Effect.Effect<boolean, string> => Effect.never],
  ])("a process record %s ends the process having run nothing", async (name, record) => {
    const marker = join(dir, `process-${name.length}`);
    let pid = 0;

    await Effect.runPromise(
      Effect.gen(function* () {
        const running = yield* Effect.forkChild(
          check(`touch ${marker}; sleep 30`, {
            spawned: (process) => {
              pid = process.pid;

              return record();
            },
          }).pipe(Effect.exit)
        );

        yield* Effect.promise(async () => {
          for (let tries = 0; tries < 200 && pid === 0; tries += 1) await Bun.sleep(10);
        });
        yield* Effect.promise(settle);
        yield* Fiber.interrupt(running);
      })
    );

    expect(pid).toBeGreaterThan(1);
    expect(await gone(pid)).toBe(true);
    expect(existsSync(marker)).toBe(false);
  });

  test("a Daemon killed before it lets the command run leaves nothing running", async () => {
    const marker = join(dir, "crashed");

    const daemon = Bun.spawn(
      [
        process.execPath,
        join(import.meta.dir, "held.testing.ts"),
        `touch ${marker}; sleep 30`,
        dir,
      ],
      { stdin: "ignore", stdout: "pipe", stderr: "ignore" }
    );

    const pid = Number((await new Response(daemon.stdout).text()).trim());

    await daemon.exited;
    expect(daemon.signalCode).toBe("SIGKILL");
    expect(pid).toBeGreaterThan(1);
    // The held process read the end of its input and left without running the command.
    expect(await gone(pid)).toBe(true);
    expect(existsSync(marker)).toBe(false);
  });
});

/** A process in its own group that lives until killed, as a check's command does. */
const sleeper = () =>
  Bun.spawn(["sleep", "30"], {
    detached: true,
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
  });

const recordOf = (pid: number): LoopCheckProcess => ({
  pid,
  pgid: pid,
  started: startedOf(pid) ?? "unreadable",
  boot: liveLoopProcessHost.boot() ?? "unreadable",
});

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);

    return true;
  } catch {
    return false;
  }
};

describe("what a restart may signal of a recorded run", () => {
  test("a run with no process has nothing to kill", async () => {
    expect(await settleLoopRun(null)).toBe("unspawned");
  });

  test("the recorded process, still itself, is killed", async () => {
    const child = sleeper();

    try {
      expect(await settleLoopRun(recordOf(child.pid))).toBe("ended");
      await child.exited;
      expect(child.signalCode).toBe("SIGKILL");
    } finally {
      child.kill("SIGKILL");
    }
  });

  test.each([
    ["another boot", (run: LoopCheckProcess) => ({ ...run, boot: "an-earlier-boot" })],
    ["another start time", (run: LoopCheckProcess) => ({ ...run, started: "an-earlier-start" })],
  ])("a process recorded on %s is someone else's: nothing is signalled", async (_, recorded) => {
    const child = sleeper();

    try {
      expect(await settleLoopRun(recorded(recordOf(child.pid)))).toBe("orphaned");
      await settle();
      expect(alive(child.pid)).toBe(true);
    } finally {
      child.kill("SIGKILL");
    }
  });

  test("a root that is gone leaves its process group alone", async () => {
    // The root starts a child in its own group, says its pid, and waits to be told to leave.
    const root = Bun.spawn(["/bin/sh", "-c", "sleep 30 & echo $!; read _"], {
      detached: true,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "ignore",
    });

    const reader = root.stdout.getReader();
    const member = Number(new TextDecoder().decode((await reader.read()).value).trim());

    try {
      const recorded = recordOf(root.pid);

      void root.stdin.end();
      await root.exited;
      expect(alive(member)).toBe(true);

      expect(await settleLoopRun(recorded)).toBe("orphaned");
      await settle();
      expect(alive(member)).toBe(true);
    } finally {
      process.kill(member, "SIGKILL");
    }
  });

  test.each([
    ["its process", { state: () => ({ kind: "unreadable" }) }],
    ["this boot", { boot: () => null }],
  ] satisfies ReadonlyArray<[string, Partial<LoopProcessHost>]>)(
    "when %s can't be read nothing is signalled and nothing is settled",
    async (_, unreadable) => {
      const child = sleeper();

      try {
        const outcome = await settleLoopRun(recordOf(child.pid), {
          ...liveLoopProcessHost,
          ...unreadable,
        });

        expect(outcome).toBe("unreadable");
        await settle();
        expect(alive(child.pid)).toBe(true);
      } finally {
        child.kill("SIGKILL");
      }
    }
  );
});

describe("a restart signals only while the recorded root is still that process", () => {
  const ROOT = 100;

  const RUN: LoopCheckProcess = { pid: ROOT, pgid: ROOT, started: "t100", boot: "boot" };

  /** What the recorded root reads as now. */
  interface Root {
    now: ReturnType<LoopProcessHost["state"]>;
  }

  /** A Host with `ROOT` and two descendants the scan finds; `root` is what the root reads as. */
  const host = (root: Root, signalled: Array<string>) =>
    ({
      boot: () => "boot",
      state: (pid) => (pid === ROOT ? root.now : { kind: "alive", started: `t${pid}` }),
      scan: (tracked) => {
        tracked.set(101, "t101").set(102, "t102");

        return Promise.resolve();
      },
      kill: (pid) => void signalled.push(`pid ${pid}`),
      killGroup: (pid) => Promise.resolve(void signalled.push(`group ${pid}`)),
    }) satisfies LoopProcessHost;

  const OWN = { kind: "alive", started: "t100" } as const;

  test("still itself: what left its group is killed, then its group", async () => {
    const signalled: Array<string> = [];

    expect(await settleLoopRun(RUN, host({ now: OWN }, signalled))).toBe("ended");
    expect(signalled).toEqual(["pid 101", "pid 102", "group 100"]);
  });

  test.each([
    ["gone", { kind: "gone" }, "orphaned"],
    ["another process", { kind: "alive", started: "later" }, "orphaned"],
    ["unreadable", { kind: "unreadable" }, "unreadable"],
  ] as const)(
    "a root that is %s once the Host's processes were scanned gets no signal",
    async (_, after, outcome) => {
      const signalled: Array<string> = [];
      const root: Root = { now: OWN };
      const scanned = host(root, signalled);

      const during: LoopProcessHost = {
        ...scanned,
        // The scan takes seconds on a busy Host: the root changes while it runs.
        scan: async (tracked) => {
          await scanned.scan(tracked);
          root.now = after;
        },
      };

      expect(await settleLoopRun(RUN, during)).toBe(outcome);
      expect(signalled).toEqual([]);
    }
  );

  test("a root that goes between two signals stops them: its group is left alone", async () => {
    const signalled: Array<string> = [];
    const root: Root = { now: OWN };
    const scanned = host(root, signalled);

    const outcome = await settleLoopRun(RUN, {
      ...scanned,
      kill: (pid) => {
        scanned.kill(pid);
        root.now = { kind: "gone" };
      },
    });

    expect(outcome).toBe("orphaned");
    expect(signalled).toEqual(["pid 101"]);
  });

  test("a real root that exits during the scan: no signal reaches its pid or its group", async () => {
    const child = sleeper();
    const signalled: Array<string> = [];

    const outcome = await settleLoopRun(recordOf(child.pid), {
      ...liveLoopProcessHost,
      scan: async (tracked) => {
        await liveLoopProcessHost.scan(tracked);
        child.kill("SIGKILL");
        await child.exited;
      },
      kill: (pid) => void signalled.push(`pid ${pid}`),
      killGroup: (pid) => Promise.resolve(void signalled.push(`group ${pid}`)),
    });

    expect(outcome).toBe("orphaned");
    expect(signalled).toEqual([]);
  });
});

test("a held process that is never let run is ended by its stop", async () => {
  const marker = join(dir, "stopped");
  const run = startLoopCommand({ command: `touch ${marker}`, cwd: dir, timeoutMs: 10_000 });

  if ("failed" in run) throw new Error(run.failed);
  await settle();
  await run.stop();

  expect(await run.result).toMatchObject({ exitCode: null, reason: "it was stopped" });
  expect(existsSync(marker)).toBe(false);
});

describe("letting a held command run can fail", () => {
  test("a process that could not be told to run is ended, and the check reads as not run", async () => {
    const marker = join(dir, "unreleased");
    let pid = 0;

    // The write to the held process fails, as on a pipe whose reader is gone.
    const start: typeof startLoopCommand = (input) => {
      const run = startLoopCommand(input);

      if ("failed" in run) return run;
      pid = run.pid;

      return { ...run, release: () => Promise.reject(new Error("write EPIPE")) };
    };

    const outcome = await Effect.runPromise(check(`touch ${marker}; sleep 30`, {}, start));

    expect(outcome).toMatchObject({
      kind: "read",
      reading: { exitCode: null, summary: "it could not be let run: write EPIPE" },
    });
    expect(pid).toBeGreaterThan(1);
    expect(await gone(pid)).toBe(true);
    expect(existsSync(marker)).toBe(false);
  });

  test("a held process that is already over is not let run: its release fails", async () => {
    const marker = join(dir, "dead-gate");
    const run = startLoopCommand({ command: `touch ${marker}`, cwd: dir, timeoutMs: 10_000 });

    if ("failed" in run) throw new Error(run.failed);
    process.kill(run.pid, "SIGKILL");
    expect(await gone(run.pid)).toBe(true);
    await settle();

    await Promise.resolve(
      expect(run.release()).rejects.toThrow("its process ended before it was let run")
    );
    await run.stop();
    expect(existsSync(marker)).toBe(false);
  });

  test("a check interrupted while its command is let run ends the process", async () => {
    const marker = join(dir, "interrupted-release");
    let pid = 0;

    // The release never returns: the interrupt lands inside it.
    const start: typeof startLoopCommand = (input) => {
      const run = startLoopCommand(input);

      if ("failed" in run) return run;
      pid = run.pid;

      return { ...run, release: () => new Promise<void>(() => {}) };
    };

    await Effect.runPromise(
      Effect.gen(function* () {
        const running = yield* Effect.forkChild(
          check(`touch ${marker}; sleep 30`, {}, start).pipe(Effect.exit)
        );

        yield* Effect.promise(async () => {
          for (let tries = 0; tries < 200 && pid === 0; tries += 1) await Bun.sleep(10);
        });
        yield* Effect.promise(settle);
        yield* Fiber.interrupt(running);
      })
    );

    expect(pid).toBeGreaterThan(1);
    expect(await gone(pid)).toBe(true);
    expect(existsSync(marker)).toBe(false);
  });
});
