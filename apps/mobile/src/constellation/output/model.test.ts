import { describe, expect, test } from "bun:test";
import { claimOf, outputView, taskDetail, type Viewer } from "./model.ts";
import { B3_SUMMARY, paperConstellation } from "./paper.testing.ts";

const NOW = Date.parse("2026-12-15T14:00:00Z");

const source = paperConstellation(NOW);

const lead: Viewer = { role: "lead", sessionId: "lead", taskId: null };

const worker: Viewer = { role: "worker", sessionId: "A3-worker", taskId: "A3" };

const taskRow = (view: ReturnType<typeof outputView>, id: string) => {
  const row = view.rows.find((r) => r.kind !== "group" && r.kind !== "loop" && r.id === id);

  if (row === undefined || row.kind !== "task") throw new Error(`no row ${id}`);

  return row;
};

describe("outputView", () => {
  test("the Lead's header reads as the Desktop App's, its chip the first claim handed over", () => {
    const view = outputView(source, lead, "Release train", NOW);

    expect(view.ledBy).toBe("led by this session");
    expect(view.accepted).toBe("5/12 accepted");
    expect(view.runtime).toBe("1h 12m");
    expect(view.attention).toEqual({ taskId: "B3", text: "B3's claim handed to you" });
    expect(view.initial).toBe("B3");
  });

  test("a worker's Output opens on its own Task and is led by the Lead by name", () => {
    const view = outputView(source, worker, "Release train", NOW);

    expect(view.ledBy).toBe("led by Release train");
    expect(view.initial).toBe("A3");
  });

  test("a working row's state word carries how long it has run; a gate's, what it waits on", () => {
    const view = outputView(source, lead, null, NOW);

    expect(taskRow(view, "A3").stateWord).toBe("working · 1h");
    expect(taskRow(view, "A3").second).toBeNull();
    expect(taskRow(view, "C4").stateWord).toBe("after C3");
  });

  test("the strip has a segment per Task, folded groups included", () => {
    const folded = outputView(source, lead, null, NOW, new Map([["settings", false]]));

    expect(folded.rows.some((r) => r.kind === "task" && r.id === "A1")).toBe(false);
    expect(folded.segments.map((s) => s.id)).toContain("A1");
    expect(folded.segments).toHaveLength(12);
  });

  test("a Loop is a row where it was declared, with its round", () => {
    const looped = paperConstellation(NOW, false, true);

    const rows = outputView(looped, lead, null, NOW).rows;
    const at = rows.findIndex((r) => r.kind === "loop");
    const review = rows.findIndex((r) => r.kind === "group" && r.name === "review");

    // Declared third, after the groups of A1 and B1 and before the one C2 opens.
    expect(at).toBeGreaterThan(0);
    expect(at).toBeLessThan(review);

    expect(rows[at]).toEqual({
      kind: "loop",
      id: "S1",
      title: "Relay pairing",
      round: "round 2 of 3",
    });
  });
});

describe("an open row", () => {
  test("a handed claim shows its summary for the verdict", () => {
    const row = taskRow(outputView(source, lead, null, NOW), "B3");

    expect(claimOf(source, row)).toEqual({ summary: B3_SUMMARY, handed: true });
  });

  test("a working Task shows its Attempt, worker, branch and what it unblocks (MR-3c)", () => {
    expect(taskDetail(source, "A3", worker)).toEqual([
      { label: "Attempt", value: "1" },
      { label: "Worker", value: "this session · Claude Code" },
      { label: "Branch", value: "A3" },
      { label: "Unblocks", value: "A4" },
    ]);
  });
});
