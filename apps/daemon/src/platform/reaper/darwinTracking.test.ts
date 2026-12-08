import { expect, test } from "bun:test";
import type { ProcessStatus } from "../processTable.ts";
import { collectUntilRetired } from "./command.ts";
import { trackDarwinProcess } from "./darwin.ts";
import { OwnedProcessTree } from "./tree.ts";

const root = { pid: 10, exitCode: 0, signalCode: null };

const track = (
  rows: Map<number, ProcessStatus>,
  observing = true,
  ownedProcesses = (): ReadonlyArray<readonly [number, string]> => []
) => {
  const tree = new OwnedProcessTree(root.pid, {
    status: (pid) => rows.get(pid),
    children: (pid) => [...rows.keys()].filter((child) => rows.get(child)?.parentPid === pid),
    signal: (pid) => void rows.delete(pid),
  });

  const ready: Array<{ forks: Set<number>; complete: boolean }> = [];

  const tracking = trackDarwinProcess(root, "test", true, {
    tree: () => tree,
    watchForks: () =>
      observing ? { watch: () => true, poll: () => ready.shift(), close() {} } : undefined,
    ownedProcesses,
  });

  return {
    ...tracking,
    forked: (pid: number) => ready.push({ forks: new Set([pid]), complete: true }),
  };
};

const row = (parentPid: number, started: string): ProcessStatus => ({
  parentPid,
  started,
  group: 10,
  dead: false,
});

test.each([true, false])(
  "a fork with no newly captured child prevents confirmation (during retirement: %s)",
  async (duringRetirement) => {
    const rows = new Map([
      [10, row(2, "root")],
      [20, row(10, "earlier child")],
    ]);

    const tracking = track(rows);
    tracking.capture();
    tracking.forked(10);

    if (!duringRetirement) tracking.capture();
    rows.delete(10);

    const result = await collectUntilRetired(
      { retire: tracking.retire },
      { signal: new AbortController().signal, timeoutMs: 500 },
      async () => "finished",
      (reason) => reason
    );

    expect(result).toBe("could not retire");
    expect([...rows.keys()]).toEqual([]);
  }
);

test("a newly observed child accounts for its parent's fork", async () => {
  const rows = new Map([[10, row(2, "root")]]);
  const tracking = track(rows);
  rows.set(20, row(10, "child"));
  tracking.forked(10);
  tracking.capture();
  rows.delete(10);

  expect(await tracking.retire()).toBe(true);
  expect([...rows.keys()]).toEqual([]);
});

test.each([
  [1, true],
  [2, false],
] as const)(
  "one recovered orphan cannot account for %s missing notices beyond its own",
  async (count, confirmed) => {
    const rows = new Map([[10, row(2, "root")]]);
    const tracking = track(rows, true, () => [[20, "orphan"]]);

    for (let i = 0; i < count; i++) {
      tracking.forked(10);
      tracking.capture();
    }

    rows.set(20, row(1, "orphan"));
    rows.delete(10);

    expect(await tracking.retire()).toBe(confirmed);
    expect([...rows.keys()]).toEqual([]);
  }
);

test("dedicated retirement is unconfirmed without a fork observer", async () => {
  const rows = new Map([[10, row(2, "root")]]);
  const tracking = track(rows, false);
  rows.delete(10);

  expect(await tracking.retire()).toBe(false);
});
