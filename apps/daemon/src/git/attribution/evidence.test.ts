import { expect, test } from "bun:test";
import { filePatch, SessionId, TurnItem } from "@polaris/protocol";
import { pathsUnder, WriterBuilder } from "./evidence.ts";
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
  writer.items(items, pathsUnder(ROOT, cwd, changed), WINDOW);

  const evidence: Evidence = {
    mine: { claims: new Map(), unlistedAfter: [] },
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
