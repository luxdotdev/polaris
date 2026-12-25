import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { filePatch, SessionId, TurnItem } from "@polaris/protocol";
import { awayFrom, pathsUnder, type Worklog, WriterBuilder, writesUnder } from "./evidence.ts";
import { foldsCase, rootNames } from "./neighbours.ts";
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
    writesUnder(awayFrom(ROOT, [ROOT], own), pathsUnder(ROOT, own, []), item);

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
    writesUnder(awayFrom(root, [root], own), pathsUnder(root, own, []), item);

  expect(under(command(5, { cwd: own, command: `echo a > ${root}/a.ts` }))).toBe(true);
  expect(under(command(5, { cwd: root }))).toBe(true);
  expect(under(command(5, { cwd: own }))).toBe(false);
});

test("a command may name the root from the home folder, or as the shared session was given it", () => {
  const root = join(homedir(), "code/app");
  const own = "/elsewhere";
  const away = awayFrom(root, rootNames(root, "/links/app"), own);

  for (const path of ["~/code/app", "$HOME/code/app", "${HOME}/code/app", "/links/app"])
    expect(
      writesUnder(
        away,
        pathsUnder(root, own, []),
        command(5, { cwd: own, command: `cp a.ts "${path}/a.ts"` })
      )
    ).toBe(true);
});

test("a checkout is named through whatever symlink the shared session was started below", async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "polaris-names-")));

  try {
    const root = join(dir, "app");
    await mkdir(join(root, "packages/web"), { recursive: true });
    await symlink(root, join(dir, "link"));
    await symlink(join(root, "packages"), join(dir, "packages"));
    await symlink(join(root, "packages/web"), join(root, "web"));

    for (const [cwd, highest] of [
      ["link/packages/web", "link"],
      // Gone since, or reached by a second symlink inside the first.
      ["link/packages/removed/src", "link"],
      ["link/web", "link"],
      // One that leads into the checkout names no more than the folder it leads to.
      ["packages/web", "packages"],
      ["app/packages", "app"],
    ] as const) {
      const names = rootNames(root, join(dir, cwd));
      expect(names, cwd).toContain(join(dir, highest));
      expect(names, cwd).toContain(root);
      expect(names, cwd).not.toContain(dir);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a session's folder inside the root hides no other way the command names the root", async () => {
  // As git gives a root: the home folder's real path, which `~` names too.
  const root = join(await realpath(homedir()), "code/app");
  const own = join(root, ".worktrees/w1");
  const away = awayFrom(root, rootNames(root, root), own);

  const under = (text: string) =>
    writesUnder(away, pathsUnder(root, own, []), command(5, { cwd: own, command: text }));

  expect(under(`cd ${own} && cp a.ts ~/code/app/a.ts`)).toBe(true);
  expect(under(`cp a.ts ${own}/../../a.ts`)).toBe(true);
  expect(under(`cp a.ts ${own}/src/../../../a.ts`)).toBe(true);
  expect(under(`cd ${own} && make`)).toBe(false);
  expect(under(`cd "${own}" && cp ${own}/a.ts '${own}/b.ts'`)).toBe(false);

  // Quoted or escaped, a step up or a longer name still leads out of it.
  for (const text of [
    `cp a.ts "${own}"/../../a.ts`,
    `cp a.ts ${own}/"src"/../../../a.ts`,
    `cp a.ts ${own}/my\\ dir/../../../a.ts`,
    `cp a.ts ${own}/"."./../a.ts`,
    `cd ${own} && cp a.ts ../../a.ts`,
    `cp a.ts "${own}"2/a.ts`,
    `cp a.ts ${own}\\ 2/a.ts`,
  ])
    expect([text, under(text)]).toEqual([text, true]);
});

test("a command that ran in the root through a symlink wrote there", async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "polaris-away-")));

  try {
    const [root, link] = [join(dir, "app"), join(dir, "link")];
    await mkdir(root);
    await symlink(root, link);
    const away = awayFrom(root, [root], "/elsewhere");

    expect(writesUnder(away, pathsUnder(root, "/elsewhere", []), command(5, { cwd: link }))).toBe(
      true
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a session at work elsewhere that wrote here may still be writing, whichever agent was read first", () => {
  const running = { items: [], during: { from: WINDOW.from, to: Infinity } };
  const ended = { items: [fileChange("/repo/a.ts")], during: WINDOW };

  const unsettled = (logs: ReadonlyArray<Worklog>) => {
    const writer = new WriterBuilder();
    const away = awayFrom(ROOT, [ROOT], "/elsewhere");

    for (const log of logs)
      writer.read(log, { pathOf: pathsUnder(ROOT, "/elsewhere", []), window: WINDOW, away });

    return writer.build().unsettledFrom;
  };

  expect(unsettled([running, ended])).toBe(WINDOW.from);
  expect(unsettled([ended, running])).toBe(WINDOW.from);
  expect(unsettled([running])).toBe(Infinity);
});

test("another spelling of the root names it, in another case only where the volume takes one", async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "polaris-spelled-")));

  try {
    const root = join(dir, "App");
    const own = join(root, ".worktrees/w1");
    await mkdir(own, { recursive: true });
    const away = awayFrom(root, [root], own);

    const under = (text: string) =>
      writesUnder(away, pathsUnder(root, own, []), command(5, { cwd: own, command: text }));

    for (const spelled of [`${dir}//App`, `${dir}/./App`, `${dir}/././/App`])
      expect([spelled, under(`cp a.ts ${spelled}/a.ts`)]).toEqual([spelled, true]);

    const cased = join(dir, "aPP");
    expect(under(`cp a.ts ${cased}/a.ts`)).toBe(existsSync(cased));

    expect(under(`cd ${dir}//App/.worktrees/./w1 && make`)).toBe(false);
    expect(under(`cp a.ts ${dir}//Apple/a.ts`)).toBe(false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a folder removed since took names as the volume it was on does", async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "polaris-removed-")));

  try {
    const folds = existsSync(dir.toUpperCase());

    expect(foldsCase(dir)).toBe(folds);
    expect(foldsCase(join(dir, "gone/App"))).toBe(folds);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
