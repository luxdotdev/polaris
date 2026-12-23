import { describe, expect, test } from "bun:test";
import { moveWorkspace, orderWorkspaces, Workspace } from "./domain.ts";
import { WorkspaceId } from "./ids.ts";

/** Registered in the order given, a day apart. */
const registered = (...names: ReadonlyArray<string>): ReadonlyArray<Workspace> =>
  names.map(
    (name, index) =>
      new Workspace({
        id: WorkspaceId.make(name),
        path: `/work/${name}`,
        name,
        isGitRepo: true,
        worktreeRoot: `/work/${name}.worktrees`,
        hidden: false,
        registeredAt: `2026-10-0${index + 1}T00:00:00Z`,
      })
  );

const names = (list: Iterable<Workspace>) => orderWorkspaces(list).map((w) => w.name);

const move = (list: ReadonlyArray<Workspace>, name: string, before: string | null) => {
  const moved = list.find((w) => w.name === name);

  if (moved === undefined) throw new Error(`no ${name}`);

  const changed = new Map(
    moveWorkspace(list, moved, before === null ? null : WorkspaceId.make(before)).map((w) => [
      w.id,
      w,
    ])
  );

  return list.map((w) => changed.get(w.id) ?? w);
};

describe("a Host's Workspace order", () => {
  test.each([
    ["to the front", "c", "a", ["c", "a", "b", "d"]],
    ["forward past others", "a", "d", ["b", "c", "a", "d"]],
    ["to the end", "b", null, ["a", "c", "d", "b"]],
    ["before itself", "b", "b", ["a", "b", "c", "d"]],
  ] as const)("moves %s", (_, name, before, expected) => {
    // Handed over newest first: the order never depends on how the Host lists them.
    const list = registered("a", "b", "c", "d").toReversed();

    expect(names(move(list, name, before))).toEqual([...expected]);
  });

  test("a later move keeps the earlier ones, and a new Workspace lands last", () => {
    const [d, ...placed] = registered("d", "a", "b", "c");
    const moved = move(move(placed, "c", "a"), "b", "a");

    // Registered before the rest, yet never placed: it still goes last.
    expect(names([...(d === undefined ? [] : [d]), ...moved])).toEqual(["c", "b", "a", "d"]);
  });

  test("a move to where it already is changes nothing", () => {
    const list = registered("a", "b", "c");
    const [a] = list;

    expect(a === undefined ? null : moveWorkspace(list, a, WorkspaceId.make("b"))).toEqual([]);
  });
});
