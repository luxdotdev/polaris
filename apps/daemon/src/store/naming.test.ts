import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { TurnItem } from "@polaris/protocol";
import { Schema } from "effect";
import { namingGlob, WRITTEN_WHERE } from "./naming.ts";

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

const names = (item: TurnItem, path: string) => {
  using db = new Database(":memory:");

  const found = db
    .query<{ data: string }, [string, string]>(
      `SELECT data FROM (SELECT ? AS data) WHERE ${WRITTEN_WHERE} GLOB ?`
    )
    .get(Schema.encodeSync(Schema.fromJsonString(TurnItem))(item), namingGlob(path));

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
