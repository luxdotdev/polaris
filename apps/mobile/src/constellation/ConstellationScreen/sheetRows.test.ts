import { describe, expect, test } from "bun:test";
import { AttemptId, ConstellationQuestion, OpenQuestion } from "@polaris/protocol";
import { Match } from "effect";
import { constellationView, type ConstellationSource } from "../model.ts";
import { attempt, claim, NOW, projection, source, task } from "./fixtures.testing.ts";
import { type SheetRow, sheetRows } from "./sheetRows.ts";

const asks = (attemptId: string) =>
  new OpenQuestion({
    attemptId: AttemptId.make(attemptId),
    question: new ConstellationQuestion({
      id: "q1",
      to: "user",
      text: "Which base?",
      blocking: true,
    }),
    askedAt: new Date(NOW).toISOString(),
  });

const handed = { state: "review", claim, claimedAt: "2026-10-27T11:50:00Z" } as const;

/** Declared H1–H3 (hosts), then R1–R2 (review), then C1 (chart). */
const planned = (): ConstellationSource =>
  source(
    [
      task("H1", { group: "hosts" }),
      task("H2", { group: "hosts" }),
      task("H3", { group: "hosts" }),
      task("R1", { group: "review" }),
      task("R2", { group: "review" }),
      task("C1", { group: "chart" }),
    ],
    [
      projection("H1", "working", "H1-a1"),
      projection("H2", "review", "H2-a1"),
      projection("H3", "waiting"),
      projection("R1", "working", "R1-a1"),
      projection("R2", "working", "R2-a1"),
      projection("C1", "review", "C1-a1"),
    ],
    [
      attempt("H1", 1),
      attempt("H2", 1, { ...handed, handedUpAt: "2026-10-27T11:55:00Z" }),
      attempt("R1", 1),
      attempt("R2", 1),
      // The lead is reviewing C1's claim; the user's earlier verdict on it failed to reach the Lead.
      attempt("C1", 1, handed),
    ],
    undefined,
    [asks("R1-a1")]
  );

const label = (row: SheetRow): string =>
  Match.value(row).pipe(
    Match.when({ kind: "task" }, (r) => r.id),
    Match.when({ kind: "group" }, (r) => `[${r.name}]`),
    Match.when({ kind: "needs-you" }, (r) => `[Needs you ${r.count}]`),
    Match.exhaustive
  );

describe("the Tasks sheet's order (Q36)", () => {
  test("Needs you is pinned on top, asks before handed claims before failed verdicts, then the declared groups", () => {
    const view = constellationView(planned(), NOW);
    const rows = sheetRows(view, (row) => row.id === "C1");

    expect(rows.map(label)).toEqual([
      "[Needs you 3]",
      "R1",
      "H2",
      "C1",
      "[hosts]",
      "H1",
      "H3",
      "[review]",
      "R2",
    ]);
  });

  test("a Task in a folded group still shows in Needs you, and only there", () => {
    const view = constellationView(planned(), NOW, new Map([["review", false]]));
    const ids = sheetRows(view, () => false).flatMap((r) => (r.kind === "task" ? [r.id] : []));

    expect(ids).toEqual(["R1", "H2", "H1", "H3", "C1"]);
  });

  test("with nothing that needs you, the list is the rail's own order with no Needs you group", () => {
    const quiet = source(
      [task("A1", { group: "a" }), task("B1", { group: "b" }), task("A2", { group: "a" })],
      [
        projection("A1", "working", "A1-a1"),
        projection("B1", "waiting"),
        projection("A2", "waiting"),
      ],
      [attempt("A1", 1)]
    );

    const view = constellationView(quiet, NOW);

    expect(sheetRows(view, () => false).map(label)).toEqual(["[a]", "A1", "A2", "[b]", "B1"]);
  });
});
