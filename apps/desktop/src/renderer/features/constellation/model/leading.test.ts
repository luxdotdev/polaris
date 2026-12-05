import { describe, expect, test } from "bun:test";
import type { ConstellationState } from "@polaris/protocol";
import { ledBy, shownOf } from "./leading.ts";

const LEAD = "lead-1";

const led = (id: string, state: ConstellationState, createdAt: string, leadSessionId = LEAD) => ({
  id,
  state,
  createdAt,
  leadSessionId,
});

const ids = (list: ReadonlyArray<{ readonly id: string }>) => list.map((c) => c.id);

// The reported case: the lead of a completed Constellation starts another.
const parity = led("parity", "completed", "2026-11-28T10:00:00.000Z");

const gateway = led("gateway", "running", "2026-12-01T09:00:00.000Z");

const v1 = led("v1", "archived", "2026-10-01T09:00:00.000Z");

describe("ledBy (the menu's order)", () => {
  test("live ones first, then completed and archived, newest first in each", () => {
    const older = led("older", "completed", "2026-11-01T10:00:00.000Z");
    const paused = led("paused", "paused", "2026-11-30T10:00:00.000Z");
    const newestArchived = led("archived-new", "archived", "2026-11-29T10:00:00.000Z");

    expect(ids(ledBy([v1, older, parity, paused, gateway, newestArchived], LEAD))).toEqual([
      "gateway",
      "paused",
      "archived-new",
      "parity",
      "older",
      "v1",
    ]);
  });

  test("leaves out other sessions' Constellations", () => {
    const other = led("other", "running", "2026-12-01T12:00:00.000Z", "lead-2");

    expect(ids(ledBy([parity, other, gateway], LEAD))).toEqual(["gateway", "parity"]);
  });
});

describe("shownOf (the tab's default)", () => {
  test("the running one over a completed one, whatever order they arrive in", () => {
    expect(shownOf(ledBy([parity, gateway], LEAD), null)?.id).toBe("gateway");
  });

  test("with none running, the most recent", () => {
    const older = led("older", "completed", "2026-11-01T10:00:00.000Z");

    expect(shownOf(ledBy([older, parity, v1], LEAD), null)?.id).toBe("parity");
  });

  test("a pick holds, archived included, but not one the session doesn't lead", () => {
    const ordered = ledBy([parity, gateway, v1], LEAD);
    const pick = (id: string) => ({ id, known: new Set(ids(ordered)) });

    expect(shownOf(ordered, pick("parity"))?.id).toBe("parity");
    expect(shownOf(ordered, pick("v1"))?.id).toBe("v1");
    expect(shownOf(ordered, pick("elsewhere"))?.id).toBe("gateway");
  });

  test("a Constellation the Lead starts after the pick takes over from it", () => {
    const pick = { id: "parity", known: new Set(["parity", "v1"]) };

    expect(shownOf(ledBy([parity, v1, gateway], LEAD), pick)?.id).toBe("gateway");
  });

  test("one started since that already finished leaves the pick standing", () => {
    const done = led("done", "completed", "2026-12-02T09:00:00.000Z");
    const pick = { id: "v1", known: new Set(["parity", "v1"]) };

    expect(shownOf(ledBy([parity, v1, done], LEAD), pick)?.id).toBe("v1");
  });

  test("no longer a lead once every one is archived", () => {
    expect(shownOf(ledBy([v1], LEAD), { id: "v1", known: new Set(["v1"]) })).toBeNull();
  });
});
