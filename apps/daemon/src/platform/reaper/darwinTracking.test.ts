import { expect, test } from "bun:test";
import type { ProcessStatus } from "../processTable.ts";
import { trackDarwinProcess } from "./darwin.ts";
import { OwnedProcessTree } from "./tree.ts";

const row = (group: number, started: string): ProcessStatus => ({
  parentPid: 1,
  group,
  started,
  dead: false,
});

test("retirement after CLI exit signals only helpers with the invocation's responsibility ID", async () => {
  const root = { pid: 10, exitCode: 0, signalCode: null };
  const sameOwner = 100n;
  const otherOwner = 200n;

  const remaining = new Map([
    [21, { owner: sameOwner, status: row(20, "term-responsive") }],
    [31, { owner: sameOwner, status: row(30, "term-resistant") }],
    [41, { owner: otherOwner, status: row(40, "independent") }],
  ]);

  const retired = trackDarwinProcess(root, sameOwner, {
    tree: (pid) =>
      new OwnedProcessTree(pid, {
        status: (id) => remaining.get(id)?.status,
        children: () => [],
        signal: (id, signal) => {
          if (id !== 31 || signal === "SIGKILL") remaining.delete(id);
        },
      }),
    ownedProcesses: (owner) =>
      [...remaining].flatMap<readonly [number, string]>(([id, entry]) =>
        entry.owner === owner ? [[id, entry.status.started]] : []
      ),
  });

  expect(await retired.retire()).toBe(true);
  expect([...remaining.keys()]).toEqual([41]);
});
