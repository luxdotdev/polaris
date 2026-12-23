import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ExitCondition, type LoopCheckProcess, TaskDefinition, TaskId } from "@polaris/protocol";
import { Cause, Effect, Exit, Fiber } from "effect";
import { planned } from "../../engine/constellation.testing.ts";
import {
  checkCommand,
  type CommandCheck,
  type CommandHooks,
  LoopChecks,
  unhooked,
} from "./check.ts";
import {
  liveLoopProcessHost,
  type LoopCommandResult,
  type LoopCommandRun,
  type LoopProcessHost,
  settleLoopRun,
  startedOf,
  startLoopCommand,
} from "./process.ts";
import { endOf, heldDescribe, heldTest, KILLED } from "./shell.testing.ts";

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
      checkout: () => Effect.succeed(dir),
      head: () => Effect.succeed("head"),
      count: () => Effect.succeed(null),
      timeoutMs: 10_000,
      start,
    })
  );

const RUN: LoopCheckProcess = { pid: 100, pgid: 100, started: "t100", boot: "boot" };

const COMMAND = "lint source";

const heldRun = (onRelease: () => Promise<void> = () => Promise.resolve()) => {
  const activity: string[] = [];
  const result = Promise.withResolvers<LoopCommandResult>();

  const start = (): LoopCommandRun => {
    activity.push("start");

    return {
      ...RUN,
      release: async () => {
        activity.push("release");
        await onRelease();
        result.resolve({ exitCode: 0, output: "", reason: null });
      },
      result: result.promise,
      stop: async () => {
        result.resolve({ exitCode: null, output: "", reason: "it was stopped" });
        await result.promise;
        activity.push("stopped");
      },
    };
  };

  return { start, activity };
};

const records = {
  refused: Effect.succeed(false),
  failed: Effect.fail("the store is closed"),
  interrupted: Effect.never,
};

type RecordEnd = keyof typeof records;

const interruptAtEntry = <E>(run: Effect.Effect<CommandCheck, E>, entered: Promise<void>) =>
  Effect.gen(function* () {
    const running = yield* Effect.forkChild(run);
    yield* Effect.promise(() => entered);
    yield* Fiber.interrupt(running);

    return yield* Fiber.await(running);
  });

const runRecorded = (
  run: Effect.Effect<CommandCheck, string>,
  end: RecordEnd,
  entered: Promise<void>
) => Effect.runPromise(end === "interrupted" ? interruptAtEntry(run, entered) : Effect.exit(run));

const expectRecordEnd = (exit: Exit.Exit<CommandCheck, string>, end: RecordEnd) => {
  switch (end) {
    case "refused":
      expect(exit).toEqual(Exit.succeed({ kind: "superseded" }));
      break;
    case "failed":
      expect(exit).toEqual(Exit.fail("the store is closed"));
      break;
    case "interrupted":
      expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(true);
      break;
  }
};

describe("a run is recorded before anything is spawned", () => {
  test.each([
    ["refused", "refused"],
    ["that fails", "failed"],
    ["interrupted before it commits", "interrupted"],
  ] satisfies Array<[string, RecordEnd]>)("a record %s spawns nothing", async (_, end) => {
    const entered = Promise.withResolvers<void>();
    const run = heldRun();

    const starting = () =>
      Effect.sync(() => {
        run.activity.push("recording");
        entered.resolve();
      }).pipe(Effect.andThen(records[end]));

    const exit = await runRecorded(check(COMMAND, { starting }, run.start), end, entered.promise);

    expectRecordEnd(exit, end);
    expect(run.activity).toEqual(["recording"]);
  });
});

const writeMarker = (marker: string) => `printf run > ${Bun.$.escape(marker)}`;

const startObserved = (marker: string) => {
  let child: Bun.Subprocess<"pipe", "pipe", "pipe"> | undefined;

  const run = startLoopCommand(
    { command: writeMarker(marker), cwd: dir, timeoutMs: 10_000 },
    {
      spawn: (argv, options) => {
        child = Bun.spawn(argv, options);

        return child;
      },
    }
  );

  if ("failed" in run) throw new Error(run.failed);

  if (child === undefined) throw new Error("The gate was not spawned");

  return { run, child };
};

heldDescribe("a run's process is recorded before its command runs", () => {
  test("the command waits for the record, then runs and is read", async () => {
    const marker = join(dir, "ordered");
    const entered = Promise.withResolvers<LoopCheckProcess>();
    const commit = Promise.withResolvers<void>();
    const releases: boolean[] = [];
    let recorded = false;

    const start: typeof startLoopCommand = (input) => {
      const run = startLoopCommand(input);

      if ("failed" in run) throw new Error(run.failed);

      return {
        ...run,
        release: () => {
          releases.push(recorded);

          return run.release();
        },
      };
    };

    const spawned = (run: LoopCheckProcess) =>
      Effect.promise(async () => {
        entered.resolve(run);
        await commit.promise;
        recorded = true;

        return true;
      });

    const outcome = await Effect.runPromise(
      Effect.gen(function* () {
        const running = yield* Effect.forkChild(check(writeMarker(marker), { spawned }, start));
        const run = yield* Effect.promise(() => entered.promise);
        expect(releases).toEqual([]);
        expect(startedOf(run.pid)).toBe(run.started);
        expect(liveLoopProcessHost.boot()).toBe(run.boot);
        expect(existsSync(marker)).toBe(false);
        commit.resolve();

        return yield* Fiber.join(running);
      })
    );

    expect(releases).toEqual([true]);
    expect(outcome).toMatchObject({ kind: "read", reading: { exitCode: 0 } });
    expect(existsSync(marker)).toBe(true);
  }, 15_000);

  test.each([
    ["that is refused", "refused"],
    ["that fails", "failed"],
    ["interrupted", "interrupted"],
  ] satisfies Array<[string, RecordEnd]>)(
    "a process record %s ends the process having run nothing",
    async (_, end) => {
      const entered = Promise.withResolvers<void>();
      const run = heldRun();
      const observed: LoopCheckProcess[] = [];

      const spawned = (process: LoopCheckProcess) =>
        Effect.sync(() => {
          observed.push(process);
          run.activity.push("recording");
          entered.resolve();
        }).pipe(Effect.andThen(records[end]));

      const exit = await runRecorded(check(COMMAND, { spawned }, run.start), end, entered.promise);

      expectRecordEnd(exit, end);
      expect(observed).toEqual([RUN]);
      expect(run.activity).toEqual(["start", "recording", "stopped"]);
    }
  );

  test("a Daemon killed before it lets the command run leaves nothing running", async () => {
    const marker = join(dir, "crashed");

    const daemon = Bun.spawn(
      [process.execPath, join(import.meta.dir, "held.testing.ts"), writeMarker(marker), dir],
      { stdin: "ignore", stdout: "pipe", stderr: "pipe" }
    );

    const [line] = await Promise.all([
      new Response(daemon.stdout).text(),
      new Response(daemon.stderr).text(),
      daemon.exited,
    ]);

    expect(daemon.signalCode).toBe("SIGKILL");
    expect(Number(line.trim())).toBeGreaterThan(1);
    expect(existsSync(marker)).toBe(false);
  }, 15_000);
});

const settleWith = async (probes: Partial<LoopProcessHost>) => {
  const activity: string[] = [];

  const outcome = await settleLoopRun(RUN, {
    boot: () => RUN.boot,
    state: () => ({ kind: "alive", started: RUN.started }),
    scan: async () => void activity.push("scan"),
    kill: (pid) => void activity.push(`pid ${pid}`),
    killGroup: async (pid) => void activity.push(`group ${pid}`),
    ...probes,
  });

  return { outcome, activity };
};

describe("what a restart may signal of a recorded run", () => {
  test("a run with no process has nothing to kill", async () => {
    expect(await settleLoopRun(null)).toBe("unspawned");
  });

  test("the recorded process, still itself, is killed", async () => {
    const ready = Promise.withResolvers<string>();

    const child = Bun.spawn(
      [process.execPath, "-e", 'process.on("message", () => {}); process.send("ready");'],
      { detached: true, ipc: ready.resolve, stdin: "ignore", stdout: "ignore", stderr: "inherit" }
    );

    try {
      expect(await Promise.race([ready.promise, child.exited])).toBe("ready");
      const started = startedOf(child.pid);
      const boot = liveLoopProcessHost.boot();

      if (started === null || boot === null) throw new Error("The live fixture was not readable");

      expect(await settleLoopRun({ pid: child.pid, pgid: child.pid, started, boot })).toBe("ended");
      await child.exited;
      expect(endOf(child)).toBe(KILLED);
    } finally {
      child.kill("SIGKILL");
      await child.exited;
    }
  }, 15_000);

  test.each([
    ["another boot", { boot: () => "later-boot" }],
    ["another start time", { state: () => ({ kind: "alive", started: "later" }) }],
  ] satisfies Array<[string, Partial<LoopProcessHost>]>)(
    "a process recorded on %s is someone else's: nothing is signalled",
    async (_, probes) => {
      expect(await settleWith(probes)).toEqual({ outcome: "orphaned", activity: [] });
    }
  );

  test("a root that is gone leaves its process group alone", async () => {
    expect(await settleWith({ state: () => ({ kind: "gone" }) })).toEqual({
      outcome: "orphaned",
      activity: [],
    });
  });

  test.each([
    ["its process", { state: () => ({ kind: "unreadable" }) }],
    ["this boot", { boot: () => null }],
  ] satisfies Array<[string, Partial<LoopProcessHost>]>)(
    "when %s can't be read nothing is signalled and nothing is settled",
    async (_, unreadable) => {
      expect(await settleWith(unreadable)).toEqual({ outcome: "unreadable", activity: [] });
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
    ["gone", "with descendants", { kind: "gone" }, "orphaned"],
    ["another process", "with descendants", { kind: "alive", started: "later" }, "orphaned"],
    ["unreadable", "with descendants", { kind: "unreadable" }, "unreadable"],
    ["gone", "alone", { kind: "gone" }, "orphaned"],
    ["another process", "alone", { kind: "alive", started: "later" }, "orphaned"],
    ["unreadable", "alone", { kind: "unreadable" }, "unreadable"],
  ] as const)(
    "a root that is %s once the Host's processes were scanned, %s, gets no signal",
    async (_, family, after, outcome) => {
      const signalled: Array<string> = [];
      const root: Root = { now: OWN };
      const scanned = host(root, signalled);

      const during: LoopProcessHost = {
        ...scanned,
        // The scan takes seconds on a busy Host: the root changes while it runs.
        scan: async (tracked) => {
          if (family === "with descendants") await scanned.scan(tracked);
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
});

heldTest(
  "a held process that is never let run is ended by its stop",
  async () => {
    const marker = join(dir, "stopped");
    const { run, child } = startObserved(marker);

    try {
      await run.stop();
      expect(await run.result).toMatchObject({ exitCode: null, reason: "it was stopped" });
      await child.exited;
      expect(endOf(child)).toBe(KILLED);
      expect(existsSync(marker)).toBe(false);
    } finally {
      child.kill("SIGKILL");
      await child.exited;
    }
  },
  15_000
);

heldDescribe("letting a held command run can fail", () => {
  test("a process that could not be told to run is ended, and the check reads as not run", async () => {
    const run = heldRun(() => Promise.reject(new Error("write EPIPE")));
    const outcome = await Effect.runPromise(check(COMMAND, {}, run.start));

    expect(outcome).toMatchObject({
      kind: "read",
      reading: { exitCode: null, summary: "it could not be let run: write EPIPE" },
    });
    expect(run.activity).toEqual(["start", "release", "stopped"]);
  });

  test("a held process that is already over is not let run: its release fails", async () => {
    const marker = join(dir, "dead-gate");
    const { run, child } = startObserved(marker);

    try {
      child.kill("SIGKILL");
      await run.result;
      await Promise.resolve(
        expect(run.release()).rejects.toThrow("its process ended before it was let run")
      );
      expect(existsSync(marker)).toBe(false);
    } finally {
      await run.stop();
    }
  }, 15_000);

  test("a check interrupted while its command is let run ends the process", async () => {
    const entered = Promise.withResolvers<void>();
    const blocked = Promise.withResolvers<void>();

    const run = heldRun(() => {
      entered.resolve();

      return blocked.promise;
    });

    try {
      const exit = await Effect.runPromise(
        interruptAtEntry(check(COMMAND, {}, run.start), entered.promise)
      );

      expect(Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)).toBe(true);
      expect(run.activity).toEqual(["start", "release", "stopped"]);
    } finally {
      blocked.resolve();
    }
  });
});
