import { describe, expect, test } from "bun:test";
import {
  cycleSubagent,
  highlighted,
  type NavKey,
  navKey,
  navRows,
  openNav,
  type SubagentNav,
} from "./subagentNav.ts";
import type { RosterRow } from "./subagents.ts";

const row = (id: string, over: Partial<RosterRow> = {}): RosterRow => ({
  id,
  index: 0,
  agent: "general-purpose",
  harness: null,
  session: null,
  task: `Task ${id}`,
  status: "Thinking",
  working: true,
  startedAt: "2026-12-05T10:00:00.000Z",
  endedAt: null,
  ...over,
});

const ROWS = [
  row("a", { agent: "Explore", task: "Find the router", startedAt: "2026-12-05T10:00:01.000Z" }),
  row("b", { task: "Write the tests", startedAt: "2026-12-05T10:00:03.000Z" }),
  row("c", { task: "Read the docs", working: false, status: "done" }),
];

const key = (k: string, mod = false): NavKey => ({ key: k, mod });

/** Presses keys in turn from a freshly opened list; the highlighted row after each. */
const walk = (keys: ReadonlyArray<string>, rows = ROWS) => {
  let nav: SubagentNav = openNav(rows);

  return keys.map((k) => {
    nav = navKey(nav, rows, key(k))?.nav ?? nav;

    return highlighted(nav, rows)?.id ?? null;
  });
};

describe("the Subagent list's keys (ENG-1137)", () => {
  test.each([
    [
      "opens on the first row; ↓ ↓ ↓ stops at the last",
      ["ArrowDown", "ArrowDown", "ArrowDown"],
      ["b", "c", "c"],
    ],
    ["↑ stops at the first", ["ArrowDown", "ArrowUp", "ArrowUp"], ["b", "a", "a"]],
    ["1–9 jump to that row; past the end does nothing", ["3", "1", "9"], ["c", "a", "a"]],
    ["typing filters; the highlight falls to the first match", ["d", "o", "c"], ["a", "c", "c"]],
    ["⌫ widens the filter again", ["z", "q", "Backspace", "Backspace"], [null, null, null, "a"]],
  ])("%s", (_name, keys, expected) => {
    expect(walk(keys)).toEqual(expected);
  });

  test("the filter matches agent type, task and status, every word", () => {
    expect(navRows(ROWS, "explore router").map((r) => r.id)).toEqual(["a"]);
    expect(navRows(ROWS, "DONE").map((r) => r.id)).toEqual(["c"]);
    expect(navRows(ROWS, "  ").map((r) => r.id)).toEqual(["a", "b", "c"]);
  });

  test("⇥ follows the newest running Subagent, live; moving stops following", () => {
    let nav = navKey(openNav(ROWS), ROWS, key("Tab"))?.nav ?? openNav(ROWS);

    expect(nav.follow).toBe(true);
    expect(highlighted(nav, ROWS)?.id).toBe("b");

    const spawned = [...ROWS, row("d", { startedAt: "2026-12-05T10:00:09.000Z" })];

    expect(highlighted(nav, spawned)?.id).toBe("d");

    nav = navKey(nav, spawned, key("ArrowUp"))?.nav ?? nav;
    expect(nav.follow).toBe(false);
    expect(highlighted(nav, spawned)?.id).toBe("c");
  });

  test("with nothing running, follow mode keeps the row moved to", () => {
    const ended = ROWS.map((r) => ({ ...r, working: false }));
    const nav = navKey(openNav(ended), ended, key("2"))?.nav ?? openNav(ended);

    expect(highlighted({ ...nav, follow: true }, ended)?.id).toBe("b");
  });

  test("↵ keeps the highlighted row, esc restores; ↵ with nothing matching restores", () => {
    const open = openNav(ROWS);

    expect(navKey(open, ROWS, key("Enter"))?.outcome).toBe("keep");
    expect(navKey(open, ROWS, key("Escape"))?.outcome).toBe("restore");
    expect(navKey({ ...open, query: "zzz" }, ROWS, key("Enter"))?.outcome).toBe("restore");
  });

  test("a row that ends or goes away mid-list leaves the highlight on the first", () => {
    const nav = navKey(openNav(ROWS), ROWS, key("2"))?.nav ?? openNav(ROWS);

    expect(
      highlighted(
        nav,
        ROWS.filter((r) => r.id !== "b")
      )?.id
    ).toBe("a");
  });

  test("modified keys and keys it doesn't use go to the browser", () => {
    const open = openNav(ROWS);

    expect(navKey(open, ROWS, key("k", true))).toBeNull();
    expect(navKey(open, ROWS, key("ArrowLeft"))).toBeNull();
  });
});

describe("⌘[ / ⌘] in a Subagent tab", () => {
  test.each([
    ["a", 1, "b"],
    ["c", 1, "a"],
    ["a", -1, "c"],
    ["gone", 1, "a"],
  ] as const)("from %s by %d: %s", (from, by, to) => {
    expect(cycleSubagent(ROWS, from, by)?.id).toBe(to);
  });

  test("no Subagents: nowhere to go", () => {
    expect(cycleSubagent([], "a", 1)).toBeNull();
  });
});
