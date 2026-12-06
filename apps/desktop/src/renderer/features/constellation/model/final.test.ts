import { expect, test } from "bun:test";
import { attempt, c1Record, c1Tasks, constellationOf, task } from "../preview/graph.ts";
import { starChart } from "./chart.ts";
import { plainFacts } from "./facts.ts";
import { deriveProjections } from "./project.ts";
import { buildRail, type RailRow } from "./rail.ts";
import type { TaskRow } from "./task.ts";

const finalTask = task({ id: "Z", title: "Ship it", kind: "gate", final: true });

const rowFor = (rows: ReadonlyArray<RailRow>, id: string) =>
  rows.find((r): r is TaskRow => r.kind === "task" && r.task.id === id);

test("the final Task waits on every other top-level Task, including one added after it", () => {
  const c = constellationOf({
    tasks: [
      task({ id: "A", title: "First" }),
      task({ id: "P", title: "Parent" }),
      task({ id: "P1", title: "Child", parent: "P" }),
      finalTask,
      task({ id: "L", title: "Added later" }),
    ],
    attempts: [attempt({ taskId: "A", state: "accepted", minutes: 10 })],
  });

  const final = deriveProjections(c).find((p) => p.taskId === "Z");

  expect(final?.state).toBe("waiting");
  expect(final?.blockedBy.map(String)).toEqual(["P", "L"]);
});

test("the rail marks the final Task and says what it waits on", () => {
  const rows = buildRail(c1Record({ tasks: [...c1Tasks, finalTask] }), plainFacts()).rows;
  const row = rowFor(rows, "Z");

  expect(row?.task.final).toBe(true);
  expect(row?.look.word).toStartWith("after ");
  expect(row?.look.word).toContain("C1");
});

test("the star chart draws the final Task after every other star", () => {
  const chart = starChart([...c1Tasks, finalTask]);
  const final = chart.stars.find((s) => s.id === "Z");
  const others = chart.stars.filter((s) => s.id !== "Z");

  expect(final?.final).toBe(true);
  expect(final?.wave).toBeGreaterThan(Math.max(...others.map((s) => s.wave)));
});
