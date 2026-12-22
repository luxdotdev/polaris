import { describe, expect, test } from "bun:test";
import { c1Record } from "../preview/graph.ts";
import { plainFacts } from "./facts.ts";
import { railKey } from "./keys.ts";
import { buildRail } from "./rail.ts";

describe("keys", () => {
  const rows = buildRail(c1Record(), plainFacts()).rows;

  test("arrows move, enter focuses, tab looks for the next that needs you", () => {
    expect(railKey("ArrowDown", rows, null)).toEqual({ kind: "select", key: rows[0]!.key });
    expect(railKey("ArrowUp", rows, rows[1]!.key)).toEqual({ kind: "select", key: rows[0]!.key });
    expect(railKey("Enter", rows, "task:B1")).toMatchObject({ kind: "focus" });
    expect(railKey("Tab", rows, null)).toEqual({ kind: "next-needs-you" });
  });

  test("a and s act only on a Claim in review", () => {
    expect(railKey("a", rows, "task:B1")).toMatchObject({ kind: "review", mode: "accept" });
    expect(railKey("s", rows, "task:B1")).toMatchObject({ kind: "review", mode: "send-back" });
    expect(railKey("a", rows, "task:B2")).toBeNull();
    expect(railKey("s", rows, "task:B2")).toBeNull();
  });

  test("← from a nested Task selects its group, then folds it", () => {
    expect(railKey("ArrowLeft", rows, "task:B2")).toEqual({
      kind: "select",
      key: "group:B · Spec and tools",
    });
    expect(railKey("ArrowLeft", rows, "group:B · Spec and tools")).toMatchObject({
      kind: "toggle",
      open: false,
    });
  });
});
