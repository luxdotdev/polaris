import { describe, expect, test } from "bun:test";
import {
  EMPTY_VISITS,
  HALF_LIFE_MS,
  INITIAL_DWELL,
  INTENTIONAL_VISIT_MS,
  MAX_IDS,
  VISITS_PER_ID,
  type DwellState,
  type VisitLog,
  decodeVisitLog,
  dwellDeadline,
  encodeVisitLog,
  frecencyScores,
  nextDwell,
  recordVisit,
} from "./frecency.ts";

const NOW = 1_000_000_000_000;

const DAY = 24 * 60 * 60 * 1000;

const visits = (entries: ReadonlyArray<readonly [string, number]>): VisitLog =>
  entries.reduce((log, [id, at]) => recordVisit(log, id, at), EMPTY_VISITS);

describe("frecency", () => {
  test("more visits beat fewer, and recent visits beat old ones", () => {
    const scores = frecencyScores(
      visits([
        ["often", NOW - DAY],
        ["often", NOW - 2 * DAY],
        ["once", NOW - DAY],
        ["old", NOW - 30 * DAY],
        ["old", NOW - 31 * DAY],
      ]),
      NOW
    );

    expect(scores.get("often") ?? 0).toBeGreaterThan(scores.get("once") ?? 0);
    expect(scores.get("once") ?? 0).toBeGreaterThan(scores.get("old") ?? 0);
  });

  test("a visit loses half its weight each half-life", () => {
    const now = frecencyScores(visits([["a", NOW]]), NOW).get("a") ?? 0;
    const later = frecencyScores(visits([["a", NOW]]), NOW + HALF_LIFE_MS).get("a") ?? 0;

    expect(later).toBeCloseTo(now / 2);
  });

  test("keeps only the newest visits per id and drops the least recent ids", () => {
    const many = visits(
      Array.from({ length: VISITS_PER_ID + 5 }, (_, n) => ["a", NOW + n] as const)
    );

    expect(many.a?.length).toBe(VISITS_PER_ID);
    expect(many.a?.[0]).toBe(NOW + 5);

    // The first id is visited again, so the second is the least recent.
    const crowded = visits([
      ...Array.from({ length: MAX_IDS }, (_, n) => [`id${n}`, NOW + n] as const),
      ["id0", NOW + MAX_IDS],
      ["late", NOW + MAX_IDS + 1],
    ]);

    expect(Object.keys(crowded).length).toBe(MAX_IDS);
    expect(crowded.id1).toBeUndefined();
    expect(crowded.id0).toEqual([NOW, NOW + MAX_IDS]);
    expect(crowded.late).toEqual([NOW + MAX_IDS + 1]);
  });

  test("a stored log round-trips; anything unreadable is empty", () => {
    const log = visits([["place:settings", NOW]]);

    expect(decodeVisitLog(encodeVisitLog(log))).toEqual(log);
    expect(decodeVisitLog("{nope")).toEqual(EMPTY_VISITS);
    expect(decodeVisitLog('{"a":["x"]}')).toEqual(EMPTY_VISITS);
    expect(decodeVisitLog(null)).toEqual(EMPTY_VISITS);
  });

  test("ids named like Object's own keys record normally", () => {
    const log = visits([
      ["toString", NOW],
      ["constructor", NOW + 1],
    ]);

    expect(Object.entries(log)).toEqual([
      ["toString", [NOW]],
      ["constructor", [NOW + 1]],
    ]);
  });
});

describe("dwell", () => {
  const view = (state: DwellState, id: string | null, at: number) =>
    nextDwell(state, { type: "view", id, at });

  test("a stay of the full time is one visit, reported once", () => {
    const opened = view(INITIAL_DWELL, "session:a", NOW).state;

    expect(
      nextDwell(opened, { type: "tick", at: NOW + INTENTIONAL_VISIT_MS - 1 }).visit
    ).toBeNull();
    const done = nextDwell(opened, { type: "tick", at: NOW + INTENTIONAL_VISIT_MS });

    expect(done.visit).toBe("session:a");
    expect(nextDwell(done.state, { type: "tick", at: NOW + 60_000 }).visit).toBeNull();
    expect(dwellDeadline(done.state)).toBeNull();
  });

  test("glancing through places on the way counts none of them", () => {
    let state = view(INITIAL_DWELL, "place:a", NOW).state;

    state = view(state, "place:b", NOW + 1000).state;
    const step = view(state, "place:c", NOW + 3000);

    expect(step.visit).toBeNull();
    expect(dwellDeadline(step.state)).toBe(NOW + 3000 + INTENTIONAL_VISIT_MS);
  });

  test("leaving after the full time counts the stay even without a tick", () => {
    const opened = view(INITIAL_DWELL, "session:a", NOW).state;

    expect(view(opened, null, NOW + INTENTIONAL_VISIT_MS + 10).visit).toBe("session:a");
  });

  test("viewing the same place again does not restart its clock", () => {
    const opened = view(INITIAL_DWELL, "session:a", NOW).state;
    const again = view(opened, "session:a", NOW + 3000).state;

    expect(nextDwell(again, { type: "tick", at: NOW + INTENTIONAL_VISIT_MS }).visit).toBe(
      "session:a"
    );
  });

  test("peeking at Mission Control and back to the same session counts no second visit", () => {
    const opened = view(INITIAL_DWELL, "session:a", NOW).state;
    const counted = nextDwell(opened, { type: "tick", at: NOW + INTENTIONAL_VISIT_MS }).state;
    const peek = view(counted, null, NOW + 6000).state;
    const back = view(peek, "session:a", NOW + 8000);

    expect(back.visit).toBeNull();
    expect(dwellDeadline(back.state)).toBeNull();
    expect(nextDwell(back.state, { type: "tick", at: NOW + 60_000 }).visit).toBeNull();
  });

  test("after a peek, a different session starts its own stay", () => {
    const opened = view(INITIAL_DWELL, "session:a", NOW).state;
    const counted = nextDwell(opened, { type: "tick", at: NOW + INTENTIONAL_VISIT_MS }).state;
    const peek = view(counted, null, NOW + 6000).state;
    const other = view(peek, "session:b", NOW + 8000).state;

    expect(nextDwell(other, { type: "tick", at: NOW + 8000 + INTENTIONAL_VISIT_MS }).visit).toBe(
      "session:b"
    );
  });
});
