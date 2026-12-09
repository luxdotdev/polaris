import { describe, expect, test } from "bun:test";
import type { RailRow } from "../../../constellation/model/index.ts";
import { drillIn } from "../../constellation/index.ts";
import { APPROVING, ASKING, fixtureRecord, fixtureSessions } from "../../constellation/fixture.ts";
import {
  drillArrow,
  drillEnter,
  drillFocus,
  drillIds,
  type DrillRow,
  isDrillRow,
} from "./drill.ts";

const tree = (query = "", folds = new Map<string, boolean>()) =>
  drillIn(fixtureRecord(), fixtureSessions(), { query, folds });

const row = (rows: ReadonlyArray<RailRow>, key: string): DrillRow => {
  const found = rows.find((r) => r.key === key);

  if (found === undefined || !isDrillRow(found)) throw new Error(`no row ${key}`);

  return found;
};

describe("the drill-in on the 120-Task fixture", () => {
  test("keys move over groups, parents and Tasks, folded groups showing only their heading", () => {
    const ids = drillIds(tree().rows);

    expect(ids).toContain("group:A · Events and store");
    expect(ids).not.toContain("task:A1");
    expect(ids).toContain(`task:${ASKING}`);
    expect(ids.every((id) => /^(group|parent|task):/.test(id))).toBe(true);
  });

  test("Tab from a nested worker lands on its Task; otherwise on the first row", () => {
    const ids = drillIds(tree().rows);

    expect(drillFocus(ids, ASKING)).toBe(`task:${ASKING}`);
    expect(drillFocus(ids, "A1")).toBe(ids[0] ?? null);
  });

  test("↵ on a folded group opens it, and the opened tree shows its Tasks", () => {
    const group = row(tree().rows, "group:A · Events and store");
    const action = drillEnter(group);

    expect(action).toEqual({ kind: "toggle", fold: "A · Events and store", open: true });

    const opened = drillIds(tree("", new Map([["A · Events and store", true]])).rows);

    expect(opened).toContain("task:A1");
  });

  test("→ opens and ← folds; on a Task neither does anything", () => {
    const rows = tree().rows;
    const folded = row(rows, "group:A · Events and store");
    const open = row(rows, "group:C · Tool surface");

    expect(drillArrow(folded, "ArrowRight")).toMatchObject({ open: true });
    expect(drillArrow(folded, "ArrowLeft")).toBeNull();
    expect(drillArrow(open, "ArrowLeft")).toMatchObject({ open: false });
    expect(drillArrow(row(rows, `task:${ASKING}`), "ArrowLeft")).toBeNull();
  });

  test("↵ on a Task opens it", () => {
    expect(drillEnter(row(tree().rows, `task:${APPROVING}`))).toMatchObject({ kind: "open-task" });
  });

  test("typing flattens the tree to matching Tasks, folded groups included", () => {
    const { rows, flat } = tree("A1");
    const ids = drillIds(rows);

    expect(flat).toBe(true);
    expect(ids).toContain("task:A1");
    expect(ids.every((id) => id.startsWith("task:"))).toBe(true);
  });
});
