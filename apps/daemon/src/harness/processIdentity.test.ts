import { expect, test } from "bun:test";
import { SessionId } from "@polaris/protocol";
import { HarnessProcesses } from "./processIdentity.ts";
import { linuxProcessIdentity, parentPid, type ProcessIdentity } from "../platform/processTable.ts";

/** A process table where `hidden` PIDs belong to another user: their parent is readable, their start time isn't. */
const fakeTable = (rows: Map<number, ProcessIdentity>, hidden: ReadonlySet<number> = new Set()) => {
  const row = (pid: number) => {
    const found = rows.get(pid);

    if (!found) throw new Error("process vanished");

    return found;
  };

  return {
    identity: (pid: number) => {
      if (hidden.has(pid)) throw new Error(`cannot inspect process ${pid}`);

      return row(pid);
    },
    parentPid: (pid: number) => row(pid).parentPid,
  };
};

test("the nearest registered Harness owns descendants; unrelated processes remain the user", () => {
  const table = new Map([
    [10, { parentPid: 1, started: "10" }],
    [20, { parentPid: 10, started: "20" }],
    [30, { parentPid: 20, started: "30" }],
    [40, { parentPid: 1, started: "40" }],
  ]);

  const roots = new HarnessProcesses(fakeTable(table));

  const actor = { kind: "agentSession", sessionId: SessionId.make("session-a") } as const;
  const unregister = roots.register(10, actor);
  expect(roots.actorFor(30)).toEqual(actor);
  roots.register(20, { kind: "agentUnattributed", harnessServer: "Codex" });
  expect(roots.actorFor(30)).toEqual({ kind: "agentUnattributed", harnessServer: "Codex" });
  expect(roots.actorFor(40)).toEqual({ kind: "user" });
  table.set(20, { parentPid: 1, started: "reused" });
  expect(roots.actorFor(30)).toEqual({ kind: "user" });
  unregister();
  expect(roots.actorFor(10)).toEqual({ kind: "user" });
  expect(() => roots.actorFor(99)).toThrow("process vanished");
  table.set(40, { parentPid: 40, started: "40" });
  expect(() => roots.actorFor(40)).toThrow("invalid process ancestry");
});

test("Linux comm with spaces and closing parentheses cannot shift parent or process start time", () => {
  const stat = "72 (a tool ) (name)) S 41 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 21 928 23";
  expect(linuxProcessIdentity(stat)).toEqual({ parentPid: 41, started: "928" });
  expect(() => linuxProcessIdentity("72 (gone) S")).toThrow("invalid /proc stat");
});

test("an old process cleanup cannot remove a newer registration for its PID", () => {
  const roots = new HarnessProcesses({
    identity: () => ({ parentPid: 1, started: "1" }),
    parentPid: () => 1,
  });

  const old = roots.register(10, { kind: "agentUnattributed", harnessServer: "old" });
  roots.register(10, { kind: "agentUnattributed", harnessServer: "new" });
  old();
  expect(roots.actorFor(10)).toEqual({ kind: "agentUnattributed", harnessServer: "new" });
});

test("a client under another user's process, as every SSH and Terminal session is on macOS, is the user", () => {
  // bridge (30) ← zsh (20) ← root's sshd-session (10) ← launchd
  const table = new Map([
    [10, { parentPid: 1, started: "10" }],
    [20, { parentPid: 10, started: "20" }],
    [30, { parentPid: 20, started: "30" }],
  ]);

  const roots = new HarnessProcesses(fakeTable(table, new Set([10])));
  expect(roots.actorFor(30)).toEqual({ kind: "user" });
});

test.skipIf(process.platform === "win32")(
  "the live process table reads the parent of a process another user owns",
  () => {
    expect(parentPid(1)).toBe(0);
  }
);
