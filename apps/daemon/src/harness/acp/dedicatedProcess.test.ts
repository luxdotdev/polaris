import { expect, test } from "bun:test";
import type { ProcessStatus } from "../processTable.ts";
import { startWindowsAgent } from "./agentProcess.ts";
import { DedicatedProcessTree, stopPosixTree } from "./dedicatedProcess.ts";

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

  const tree = new DedicatedProcessTree(root.pid, {
    status: (pid) => rows.get(pid),
    children: (pid) => [...rows.keys()].filter((child) => rows.get(child)?.parentPid === pid),
    signal: (pid, signal) => {
      if (pid === -10 && signal === "SIGTERM") {
        exitCode = 0;
        rows.delete(10);
        rows.set(20, row(1, 20, "b"));
        rows.set(40, row(1, 10, "d"));
        rows.set(50, row(1, 50, "unrelated"));
      }

      if (signal === "SIGKILL") {
        if (pid === -10) rows.delete(40);
        else rows.delete(pid);
      }
    },
  });

  await stopPosixTree(root, tree);

  expect([...rows.keys()]).toEqual([50]);
});

test("Windows gates the launch on job assignment and retires the job after a crash", async () => {
  const exit = Promise.withResolvers<number>();
  const live = new Set([10, 30]);
  const job = new Set<number>();

  startWindowsAgent(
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
  exit.resolve(1);
  await exit.promise;

  expect([...live]).toEqual([30]);
});

test("Windows leaves no running supervisor if job assignment fails", () => {
  let state = "waiting";
  const exit = Promise.withResolvers<number>();

  expect(() =>
    startWindowsAgent(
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
      () => {
        throw new Error("job assignment failed");
      }
    )
  ).toThrow("job assignment failed");

  expect(state).toBe("terminated");
});
