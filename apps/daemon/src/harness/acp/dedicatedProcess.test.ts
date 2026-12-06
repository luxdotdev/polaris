import { expect, test } from "bun:test";
import type { ProcessStatus } from "../processTable.ts";
import { DedicatedProcessTree, stopPosixTree, stopWindowsTree } from "./dedicatedProcess.ts";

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

test("Windows teardown targets the live tree and leaves a retired PID alone", async () => {
  const child = { pid: 10, exitCode: null, signalCode: null };
  const live = new Set([10, 20, 30]);

  const kill = (pid: number) => {
    if (pid === 10) {
      live.delete(10);
      live.delete(20);
    } else live.delete(pid);

    return Promise.resolve();
  };

  await stopWindowsTree(child, kill);
  await stopWindowsTree({ ...child, pid: 30, exitCode: 1 }, kill);
  await stopWindowsTree({ ...child, pid: 30, signalCode: "SIGTERM" }, kill);

  expect([...live]).toEqual([30]);
});
