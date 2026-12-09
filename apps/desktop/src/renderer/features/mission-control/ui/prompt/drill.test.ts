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
    expect(ids.every((id) => /^(group|parent|task|waiting):/.test(id))).toBe(true);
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

  test("→ opens and ← folds a group; → on a Task does nothing", () => {
    const rows = tree().rows;
    const folded = row(rows, "group:A · Events and store");
    const open = row(rows, "group:C · Tool surface");

    expect(drillArrow(rows, folded, "ArrowRight")).toMatchObject({ open: true });
    expect(drillArrow(rows, folded, "ArrowLeft")).toBeNull();
    expect(drillArrow(rows, open, "ArrowLeft")).toMatchObject({ open: false });
    expect(drillArrow(rows, row(rows, `task:${ASKING}`), "ArrowRight")).toBeNull();
  });

  test("← on a nested Task selects the group it hangs under", () => {
    const rows = tree().rows;

    expect(drillArrow(rows, row(rows, "task:C9"), "ArrowLeft")).toEqual({
      kind: "select",
      key: "group:C · Tool surface",
    });
  });

  test("a large group's folded waiting line takes focus, and ↵ or → unfolds it", () => {
    const rows = tree().rows;
    const waiting = row(rows, "waiting:C · Tool surface");

    expect(drillIds(rows)).toContain(waiting.key);
    expect(drillEnter(waiting)).toMatchObject({ kind: "toggle", open: true });
    expect(drillArrow(rows, waiting, "ArrowRight")).toMatchObject({ kind: "toggle", open: true });

    const action = drillEnter(waiting);

    if (action.kind !== "toggle") throw new Error("a waiting line toggles");
    const unfolded = drillIds(tree("", new Map([[action.fold, true]])).rows);

    expect(unfolded).not.toContain(waiting.key);
    expect(unfolded).toContain("task:C11");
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
