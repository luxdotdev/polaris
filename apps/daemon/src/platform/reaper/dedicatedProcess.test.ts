import { expect, test } from "bun:test";
import type { ProcessStatus } from "../processTable.ts";
import { collectUntilRetired } from "./command.ts";
import { startWindowsProcess } from "./index.ts";
import { OwnedProcessTree, stopPosixTree } from "./tree.ts";

test("teardown escalates against captured descendants after the agent exits", async () => {
  let exitCode: number | null = null;

  const root = {
    pid: 10,
    get exitCode() {
      return exitCode;
    },
    signalCode: null,
  };

  const row = (parentPid: number, group: number, started: string): ProcessStatus => ({
    parentPid,
    group,
    started,
    dead: false,
  });

  const rows = new Map([
    [10, row(2, 10, "a")],
    [20, row(10, 20, "b")],
    [30, row(20, 30, "c")],
    [40, row(10, 10, "d")],
    [50, row(10, 50, "e")],
  ]);

  const tree = new OwnedProcessTree(root.pid, {
    status: (pid) => rows.get(pid),
    children: (pid) => [...rows.keys()].filter((child) => rows.get(child)?.parentPid === pid),
    signal: (pid, signal) => {
      if (signal === "SIGKILL") rows.delete(pid);
    },
    signalGroup: (pgid, signal) => {
      if (![...rows.values()].some(({ group }) => group === pgid)) return "absent";

      if (pgid === 10 && signal === "SIGTERM") {
        exitCode = 0;
        rows.delete(10);
        rows.set(20, row(1, 20, "b"));
        rows.set(40, row(1, 10, "d"));
        rows.set(50, row(1, 50, "unrelated"));
      }

      if (signal === "SIGKILL") {
        for (const [pid, status] of rows) if (status.group === pgid) rows.delete(pid);
      }

      return "sent";
    },
  });

  await stopPosixTree(root, tree);

  expect([...rows.keys()]).toEqual([50]);
});

test("retirement clears a captured tool group even after its leader exits", async () => {
  const root = { pid: 10, exitCode: 0, signalCode: null };

  const rows = new Map<number, ProcessStatus>([
    [10, { parentPid: 2, group: 10, started: "root", dead: false }],
    [20, { parentPid: 10, group: 20, started: "tool", dead: false }],
  ]);

  const tree = new OwnedProcessTree(root.pid, {
    status: (pid) => rows.get(pid),
    children: (pid) => [...rows.keys()].filter((child) => rows.get(child)?.parentPid === pid),
    signal: (pid) => void rows.delete(pid),
    signalGroup: (pgid, signal) => {
      const members = [...rows].filter(([, row]) => row.group === pgid);

      if (signal === "SIGKILL") for (const [pid] of members) rows.delete(pid);

      return members.length ? "sent" : "absent";
    },
  });

  tree.capture();
  rows.delete(10);
  rows.delete(20);
  rows.set(21, { parentPid: 1, group: 20, started: "helper", dead: false });
  rows.set(30, { parentPid: 1, group: 30, started: "unrelated", dead: false });

  expect(await stopPosixTree(root, tree)).toBe(true);
  expect([...rows.keys()]).toEqual([30]);
});

test.each(["new leader", "observed empty"])(
  "the macOS reaper leaves a reused group alone (%s)",
  async (reuse) => {
    const root = { pid: 10, exitCode: 0, signalCode: null };

    const rows = new Map<number, ProcessStatus>([
      [10, { parentPid: 2, group: 10, started: "original", dead: false }],
      [20, { parentPid: 1, group: 20, started: "owned", dead: false }],
    ]);

    let groupReused = false;

    const tree = new OwnedProcessTree(root.pid, {
      status: (pid) => rows.get(pid),
      children: () => [],
      signal: (pid) => void rows.delete(pid),
      signalGroup: (pgid, signal) => {
        if (pgid !== root.pid) {
          const members = [...rows].filter(([, status]) => status.group === pgid);

          if (signal !== 0) for (const [pid] of members) rows.delete(pid);

          return members.length ? "sent" : "absent";
        }

        if (!groupReused) {
          rows.set(30, { parentPid: 1, group: 10, started: "unrelated", dead: false });
          groupReused = true;

          return "absent";
        }

        if (signal !== 0) rows.delete(30);

        return "sent";
      },
    });

    rows.delete(10);

    if (reuse === "new leader") {
      rows.set(10, { parentPid: 2, group: 10, started: "replacement", dead: false });
      rows.set(30, { parentPid: 10, group: 10, started: "unrelated", dead: false });
      groupReused = true;
    }

    expect(await stopPosixTree(root, tree, () => tree.remember([[20, "owned"]]))).toBe(true);
    expect([...rows.keys()].filter((pid) => pid !== 10)).toEqual([30]);
    expect(rows.get(10)?.started).toBe(reuse === "new leader" ? "replacement" : undefined);
  }
);

test("macOS retirement fails if the group has members after SIGKILL", async () => {
  const root = { pid: 10, exitCode: 0, signalCode: null };
  const signals = new Set<number | NodeJS.Signals>();

  const tree = new OwnedProcessTree(root.pid, {
    status: () => undefined,
    children: () => [],
    signal() {},
    signalGroup: (_, signal) => {
      signals.add(signal);

      return "sent";
    },
  });

  const result = await collectUntilRetired(
    { retire: () => stopPosixTree(root, tree, undefined, 25) },
    { signal: new AbortController().signal, timeoutMs: 500 },
    async () => "[]",
    (reason) => reason
  );

  expect(result).toBe("could not retire");
  expect(signals.has("SIGTERM")).toBe(true);
  expect(signals.has("SIGKILL")).toBe(true);
});

test.each([0, 1])(
  "Windows gates the launch on job assignment and retires the job after exit %s",
  async (code) => {
    const exit = Promise.withResolvers<number>();
    const live = new Set([10, 30]);
    const job = new Set<number>();

    startWindowsProcess(
      {
        pid: 10,
        exited: exit.promise,
        send: () => {
          live.add(20);

          if (job.has(10)) job.add(20);
        },
        kill: () => {
          throw new Error("Windows teardown must not signal a dead PID");
        },
      },
      { env: {} },
      (pid) => {
        job.add(pid);

        return () => {
          for (const member of job) live.delete(member);

          return Promise.resolve(true);
        };
      }
    );

    expect([...live]).toEqual([10, 30, 20]);
    live.delete(10);
    job.delete(10);
    exit.resolve(code);
    await exit.promise;

    expect([...live]).toEqual([30]);
  }
);

test("Windows leaves no running supervisor if job assignment fails", () => {
  let state = "waiting";
  const exit = Promise.withResolvers<number>();

  expect(() =>
    startWindowsProcess(
      {
        pid: 10,
        exited: exit.promise,
        send: () => {
          state = "running";
        },
        kill: () => {
          state = "terminated";
          exit.resolve(1);
        },
      },
      { env: {} },
      () => {
        throw new Error("job assignment failed");
      }
    )
  ).toThrow("job assignment failed");

  expect(state).toBe("terminated");
});
