import { describe, expect, test } from "bun:test";
import { ConstellationId, SessionId, TaskId } from "@polaris/protocol";
import type { LeadItem } from "../model/types.ts";
import type { MissionItem } from "../model/types.ts";
import { mergeShownSections, sectionRows, stepFocus } from "./rows.ts";

const lead: LeadItem = {
  kind: "lead",
  id: "lead-1",
  title: "Billing v2 rollout",
  aliases: [],
  hostKey: "local",
  sessionId: SessionId.make("lead"),
  constellationId: ConstellationId.make("c1"),
  workers: 42,
  accepted: 96,
  total: 118,
  needsYou: [
    {
      sessionId: SessionId.make("w2"),
      taskId: TaskId.make("B2"),
      title: "Ledger backfill",
      ask: "asks",
    },
    {
      sessionId: SessionId.make("w1"),
      taskId: TaskId.make("B1"),
      title: "Invoice posting",
      ask: "handed",
    },
  ],
};

const rows = sectionRows([{ id: "needsYou", items: [lead], overflow: 0 }]);

describe("the list's rows", () => {
  test("a Lead's needs-you workers nest under it, in order, each its own focus stop", () => {
    expect(rows.map((r) => r.worker?.title ?? r.item.title)).toEqual([
      "Billing v2 rollout",
      "Ledger backfill",
      "Invoice posting",
    ]);
    expect(new Set(rows.map((r) => r.id)).size).toBe(3);
  });

  test("↑↓ step one row and stop at the ends", () => {
    const [first = null, second = null, third = null] = rows.map((r) => r.id);

    expect(stepFocus(rows, first, -1)).toBe(first);
    expect(stepFocus(rows, first, 1)).toBe(second);
    expect(stepFocus(rows, third, 1)).toBe(third);
    expect(stepFocus(rows, "gone", 1)).toBe(first);
  });
});

describe("stable rows under a focused worker", () => {
  const place = (id: string): MissionItem => ({
    kind: "place",
    id,
    placeId: id,
    title: id,
    aliases: [],
    hostKey: null,
  });

  test("a focused nested worker keeps its Lead in place when an update drops the Lead", () => {
    const shown = [{ id: "needsYou" as const, items: [lead, place("a")], overflow: 0 }];
    const next = [{ id: "needsYou" as const, items: [place("b"), place("a")], overflow: 0 }];
    const workerRow = rows[1]?.id ?? "";

    const merged = mergeShownSections(shown, next, workerRow);

    expect(sectionRows(merged).map((r) => r.id)).toContain(workerRow);
    expect(merged[0]?.items[0]?.id).toBe(lead.id);
  });
});
