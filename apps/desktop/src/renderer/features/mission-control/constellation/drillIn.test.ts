import { describe, expect, test } from "bun:test";
import { parentFold, type RailRow } from "../../constellation/model/index.ts";
import { fixtureRecord, fixtureSessions, LOOP_GROUP, LOOP_TASK } from "./fixture.ts";
import { drillIn } from "./index.ts";

const openGroups = (rows: ReadonlyArray<RailRow>) =>
  rows.flatMap((r) => (r.kind === "group" && r.open ? [r.group] : []));

describe("the drill-in into a Lead", () => {
  test("a large Constellation folds every group but those that need you or are blocked", () => {
    const tree = drillIn(fixtureRecord(), fixtureSessions());

    expect(tree.large).toBe(true);
    expect(openGroups(tree.rows)).toEqual(["C · Tool surface", "D · Daemon transport"]);
  });

  test("an opened Loop shows its Round stepper, exit condition and open Severities", () => {
    const folds = new Map([
      [LOOP_GROUP, true],
      [parentFold(LOOP_TASK), true],
    ]);

    const loop = drillIn(fixtureRecord(), fixtureSessions(), { folds }).rows.find(
      (r) => r.kind === "parent" && r.task.id === LOOP_TASK
    );

    const view = loop?.kind === "parent" ? loop.loop : null;

    expect([view?.round, view?.cap]).toEqual([2, 3]);
    expect(view?.chip.parts.map((p) => p.text).join(" ")).toBe(
      "until no open vulnerability ≥ Medium"
    );
    expect(view?.reading).toEqual({
      kind: "severity",
      badges: [
        { severity: "high", count: 1 },
        { severity: "medium", count: 2 },
        { severity: "low", count: 4 },
      ],
    });
  });

  test("it carries the rail's wells, depth, id lane and leaf Tasks, so the tab's rail draws", () => {
    const folds = new Map([
      [LOOP_GROUP, true],
      [parentFold(LOOP_TASK), true],
    ]);

    const tree = drillIn(fixtureRecord(), fixtureSessions(), { folds });

    expect(tree.ids).toHaveLength(120);
    expect(tree.tasks).toHaveLength(116);
    expect(tree.depth).toBe(2);
    expect([...tree.wells.keys()]).toContain("task:S1");
  });

  test("a query lists the matching Tasks flat, without groups or parents", () => {
    const found = drillIn(fixtureRecord(), fixtureSessions(), { query: " revoke " });

    expect(found.flat).toBe(true);
    expect(
      found.rows.map((r) =>
        r.kind === "task" ? `${r.task.id} ${r.nested ? "nested" : "flat"}` : r.kind
      )
    ).toEqual(["C1 flat"]);
  });
});
