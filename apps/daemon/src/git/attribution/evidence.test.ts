import { expect, test } from "bun:test";
import { homedir } from "node:os";
import { join } from "node:path";
import { filePatch, SessionId, TurnItem } from "@polaris/protocol";
import { pathsUnder, WriterBuilder, writesUnder } from "./evidence.ts";
import { rootNames } from "./neighbours.ts";
import { type Evidence, Verdict, verdicts } from "./verdicts.ts";

const ROOT = "/repo";

const WINDOW = { from: Date.parse("2026-12-01T09:00:00Z"), to: Date.parse("2026-12-01T10:00:00Z") };

const other = SessionId.make("s-other");

const fileChange = (
  path: string,
  extra: Partial<typeof TurnItem.cases.FileChange.Type> = {}
): TurnItem =>
  TurnItem.cases.FileChange.make({
    id: path,
    startedAt: "2026-12-01T09:30:00Z",
    changes: [{ path, kind: "modify", patch: filePatch("a\n", "b\n") }],
    status: "completed",
    ...extra,
  });

/** What the other session's `items` make of `changed`, this one having none. */
const theirs = (items: ReadonlyArray<TurnItem>, changed: ReadonlyArray<string>, cwd = ROOT) => {
  const writer = new WriterBuilder();
  writer.read(
    { items, during: WINDOW },
    { pathOf: pathsUnder(ROOT, cwd, changed), window: WINDOW, away: null }
  );

  const evidence: Evidence = {
    mine: new WriterBuilder().build(),
    others: new Map([[other, writer.build()]]),
  };

  const found = verdicts(changed, evidence, new Map());

  return changed.filter((path) => Verdict.$is("Others")(found.get(path)!));
};

test("a change that was refused, failed, or came after the Turn is no evidence", () => {
  const items = [
    fileChange("/repo/a.ts", { status: "declined" }),
    fileChange("/repo/b.ts", { status: "failed" }),
    fileChange("/repo/c.ts", { startedAt: "2026-12-01T10:30:00Z" }),
    fileChange("/repo/d.ts", { status: "running" }),
  ];

  expect(theirs(items, ["a.ts", "b.ts", "c.ts", "d.ts"])).toEqual(["d.ts"]);
});

test("an item's path is read from its session's directory; one outside the repository isn't it", () => {
  const items = [fileChange("a.ts"), fileChange("../b.ts"), fileChange("/elsewhere/c.ts")];

  expect(theirs(items, ["src/a.ts", "a.ts", "b.ts", "c.ts"], "/repo/src")).toEqual([
    "src/a.ts",
    "b.ts",
  ]);
});

test("a command that changed more files than it lists may have changed any past the last listed", () => {
  const command = TurnItem.cases.CommandExecution.make({
    id: "make",
    startedAt: "2026-12-01T09:30:00Z",
    command: "make",
    cwd: ROOT,
    output: "",
    exitCode: 0,
    status: "completed",
    changes: [
      { path: "/repo/b.ts", kind: "add" },
      { path: "/repo/d.ts", kind: "add" },
    ],
    moreChanges: 3,
  });

  // c.ts sorts between two listed files, so the command didn't change it.
  expect(theirs([command], ["b.ts", "c.ts", "d.ts", "e.ts"])).toEqual(["b.ts", "d.ts", "e.ts"]);
});

const minute = (at: number) => `2026-12-01T09:${String(at).padStart(2, "0")}:00Z`;

type Command = typeof TurnItem.cases.CommandExecution.Type;

const command = (at: number, extra: Partial<Command> = {}) =>
  TurnItem.cases.CommandExecution.make({
    id: `c-${at}`,
    startedAt: minute(at),
    command: "make",
    cwd: ROOT,
    output: "",
    exitCode: 0,
    status: "completed",
    ...extra,
  });

const said = (at: number) =>
  TurnItem.cases.AssistantMessage.make({ id: `m-${at}`, startedAt: minute(at), text: "Done." });

const tool = (at: number, kind: "mcp" | "read") =>
  TurnItem.cases.ToolCall.make({
    id: `t-${at}`,
    startedAt: minute(at),
    name: "tool",
    kind,
    title: null,
    input: null,
    output: null,
    status: "completed",
  });

/** The minutes at which a session's items may have written with no record of where. */
const unseen = (items: ReadonlyArray<TurnItem>) => {
  const writer = new WriterBuilder();
  writer.read(
    { items, during: WINDOW },
    { pathOf: pathsUnder(ROOT, ROOT, []), window: WINDOW, away: null }
  );

  const minutes = (time: number) => (time - WINDOW.from) / 60_000;

  return writer.build().unseen.map(({ from, to }) => [minutes(from), minutes(to)]);
};

test("a command nothing snapshotted may have written until the agent speaks again", () => {
  expect(unseen([command(5), command(6), said(8), said(9)])).toEqual([
    [5, 8],
    [6, 8],
  ]);
  expect(unseen([said(4), command(5)])).toEqual([[5, 60]]);
  expect(unseen([tool(5, "mcp"), tool(6, "read")])).toEqual([[5, 60]]);
});

test("one that may still run once it returned may write at any time after", () => {
  const after = [
    command(5, { backgroundTaskId: "b1" }),
    command(5, { processFinished: false }),
    command(5, { command: "docker compose up -d", changes: [] }),
  ];

  for (const item of after) expect(unseen([item, said(8)])).toEqual([[5, Infinity]]);
});

test("a command that only reads, was refused, or was seen to change nothing hides no write", () => {
  expect(
    unseen([
      command(5, { command: "cat a.ts" }),
      command(6, { status: "declined" }),
      command(7, { changes: [] }),
    ])
  ).toEqual([]);
});

test("a session at work elsewhere wrote here when its items name a path under the root", () => {
  const own = "/repo/.worktrees/w1";

  const under = (item: TurnItem) =>
    writesUnder({ root: ROOT, names: [ROOT], own }, pathsUnder(ROOT, own, []), item);

  expect(under(command(5, { cwd: own, command: "echo a > /repo/a.ts" }))).toBe(true);
  expect(under(command(5, { cwd: own, command: "cd /repo && make" }))).toBe(true);
  expect(under(command(5, { cwd: "/repo/src" }))).toBe(true);
  expect(under(fileChange("/repo/a.ts"))).toBe(true);

  expect(under(command(5, { cwd: own }))).toBe(false);
  expect(under(command(5, { cwd: own, command: `cd ${own} && make` }))).toBe(false);
  expect(under(command(5, { cwd: own, command: "make -C /repo.worktrees/w2" }))).toBe(false);
  expect(under(command(5, { cwd: own, command: "cat /repo/a.ts" }))).toBe(false);
  expect(under(fileChange("/elsewhere/a.ts"))).toBe(false);
});

test.each([
  ["around the root", "/repo", "/repo/.worktrees/w1"],
  ["that starts like the root", "/repo", "/repo.worktrees/w1"],
])("a command names the root though its session's folder is one %s", (_, own, root) => {
  const under = (item: TurnItem) =>
    writesUnder({ root, names: [root], own }, pathsUnder(root, own, []), item);

  expect(under(command(5, { cwd: own, command: `echo a > ${root}/a.ts` }))).toBe(true);
  expect(under(command(5, { cwd: root }))).toBe(true);
  expect(under(command(5, { cwd: own }))).toBe(false);
});

test("a command may name the root from the home folder, or as the shared session was given it", () => {
  const root = join(homedir(), "code/app");
  const away = { root, names: rootNames(root, "/links/app"), own: "/elsewhere" };

  for (const path of ["~/code/app", "$HOME/code/app", "${HOME}/code/app", "/links/app"])
    expect(
      writesUnder(
        away,
        pathsUnder(root, away.own, []),
        command(5, { cwd: away.own, command: `cp a.ts "${path}/a.ts"` })
      )
    ).toBe(true);
});
