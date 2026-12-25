import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { filePatch, TurnItem } from "@polaris/protocol";
import { Schema } from "effect";
import { namingGlobs, WRITTEN_WHERE } from "./naming.ts";

const command = (text: string, output = "") =>
  TurnItem.cases.CommandExecution.make({
    id: "c",
    startedAt: "2026-12-01T09:00:00.000Z",
    command: text,
    cwd: "/elsewhere",
    output,
    exitCode: 0,
    status: "completed",
  });

const wrote = (path: string) =>
  TurnItem.cases.FileChange.make({
    id: "f",
    startedAt: "2026-12-01T09:00:00.000Z",
    changes: [{ path, kind: "add" }],
    status: "completed",
  });

const names = (item: TurnItem, path: string, foldCase = false) => {
  using db = new Database(":memory:");
  const { ends, whole } = namingGlobs([path], foldCase);
  const where = foldCase ? `lower(${WRITTEN_WHERE})` : WRITTEN_WHERE;
  const any = (globs: ReadonlyArray<string>) => globs.map(() => `${where} GLOB ?`).join(" OR ");

  const found = db
    .query<{ data: string }, Array<string>>(
      `SELECT data FROM (SELECT ? AS data) WHERE (${any(ends)}) AND (${any(whole)})`
    )
    .get(Schema.encodeSync(Schema.fromJsonString(TurnItem))(item), ...ends, ...whole);

  return found !== null;
};

test("an item names a folder by its whole path, in a command or a file tool's change", () => {
  expect(names(command("make -C /code/app"), "/code/app")).toBe(true);
  expect(names(command('echo "a" > "/code/app/a.ts"'), "/code/app")).toBe(true);
  expect(names(wrote("/code/app/a.ts"), "/code/app")).toBe(true);
  expect(names(wrote("/code/[app]/a.ts"), "/code/[app]")).toBe(true);

  expect(names(command("make -C /code/app.worktrees/w1"), "/code/app")).toBe(false);
  expect(names(wrote("/code/apple/a.ts"), "/code/app")).toBe(false);
});

test("a path a command only printed isn't one it names", () => {
  expect(names(command("make", "/code/app/a.ts passed"), "/code/app")).toBe(false);
  expect(names(command(`echo '"output":"' > /code/app/a.ts`, "ok"), "/code/app")).toBe(true);
});

test("a path is found in every spelling its volume takes", () => {
  for (const path of ["/code//app/a.ts", "/code/./app/a.ts"]) {
    expect(names(wrote(path), "/code/app")).toBe(true);
    expect(names(command(`echo a > ${path}`), "/code/app")).toBe(true);
  }

  expect(names(wrote("/Code/APP/a.ts"), "/code/App", true)).toBe(true);
  expect(names(wrote("/Code/APP/a.ts"), "/code/App")).toBe(false);
  expect(names(wrote("/code/ve\u0301lo/a.ts"), "/code/v\u00e9lo")).toBe(true);
  expect(names(wrote("/code/\u0130stanbul/a.ts"), "/code/\u0130stanbul", true)).toBe(true);
  expect(names(wrote("C:\\code/app\\a.ts"), "C:\\code\\app", true)).toBe(true);
});

test("a namesake elsewhere isn't found, whatever else its item holds", () => {
  const patched = TurnItem.cases.FileChange.make({
    id: "f",
    startedAt: "2026-12-01T09:00:00.000Z",
    changes: [
      {
        path: "/code/app.worktrees/app/a.ts",
        kind: "add",
        patch: filePatch("", "// see ../../b.ts\n"),
      },
    ],
    status: "completed",
  });

  expect(names(patched, "/code/app")).toBe(false);
  expect(names(command("curl https://example.test > /pears/app/a.ts"), "/code/app")).toBe(false);
});
