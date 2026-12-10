import { expect, test } from "bun:test";
import { FIXTURE_CHECKOUT } from "../../preview/fixtures.ts";
import { buildProfile, type CallSpec, LEDGER_PROFILE } from "../../preview/profiles.ts";
import { flameLayout } from "./flame.ts";
import { minimapBands } from "./minimap.ts";
import { originsOf } from "./origin.ts";
import { hotInRange, originTimes, rangeStats } from "./rangeStats.ts";

/** 0–100 ms: route calls fetchRate (60 ms, its own JSON.parse 20 ms); 100–200 ms: round. */
const CALLS: ReadonlyArray<CallSpec> = [
  {
    fn: "recalculateOverdue",
    at: 0,
    ms: 100,
    calls: [{ fn: "fetchRate", at: 10, ms: 60, calls: [{ fn: "JSON.parse", at: 40, ms: 20 }] }],
  },
  { fn: "round", at: 100, ms: 100 },
];

const detail = buildProfile({ ...LEDGER_PROFILE, durationMs: 200 }, CALLS);

const layout = flameLayout(detail);

const byName = (stats: ReturnType<typeof rangeStats>, by: "self" | "total") =>
  Object.fromEntries(
    hotInRange(stats, by, 10).map((fn) => [
      detail.hotFunctions[fn]?.name ?? "?",
      (by === "self" ? stats.selfMs : stats.totalMs)[fn],
    ])
  );

test("hot functions are recomputed from the frames in the range, clipped to it", () => {
  // 30–80 ms: fetchRate 30–70 with JSON.parse 50–70 under it; the route around them.
  const stats = rangeStats(detail, layout, { from: 30, to: 80 });

  expect(byName(stats, "self")).toEqual({
    fetchRate: 20,
    "JSON.parse": 20,
    recalculateOverdue: 10,
  });
  expect(byName(stats, "total")).toEqual({
    recalculateOverdue: 50,
    fetchRate: 40,
    "JSON.parse": 20,
  });
  // round runs only after 100 ms: the whole recording's list would show it; this range doesn't.
  expect(byName(stats, "self")).not.toHaveProperty("round");
});

test("recursion counts once in total time, and every frame's self time once", () => {
  const recursive = buildProfile({ ...LEDGER_PROFILE, durationMs: 100 }, [
    { fn: "walk", at: 0, ms: 100, calls: [{ fn: "walk", at: 0, ms: 60 }] },
  ]);

  const stats = rangeStats(recursive, flameLayout(recursive), { from: 0, to: 100 });
  const walk = recursive.hotFunctions.findIndex((f) => f.name === "walk");

  expect(stats.totalMs[walk]).toBe(100);
  expect(stats.selfMs[walk]).toBe(100);
});

test("shares are of the range's length, not of the top-level frames' sum", () => {
  // No (root) frame: 30 ms of the 100 ms range lands on no frame at all.
  const gappy = buildProfile({ ...LEDGER_PROFILE, durationMs: 100 }, [
    { fn: "recalculateOverdue", at: 0, ms: 50 },
    { fn: "undici.request", at: 80, ms: 20 },
  ]);

  const stats = rangeStats(gappy, flameLayout(gappy), { from: 0, to: 100 });
  const times = originTimes(stats, originsOf(gappy.hotFunctions, FIXTURE_CHECKOUT.checkout));

  expect(stats.durationMs).toBe(100);
  expect(times.own / stats.durationMs).toBe(0.5);
  expect(times.dependency / stats.durationMs).toBe(0.2);
  expect(times.own + times.dependency + times.runtime + times.idle).toBe(70);
});

test("the minimap's buckets hold each band's self time as a share of the bucket", () => {
  const bands = minimapBands(layout, originsOf(detail.hotFunctions, null), 200, 4);
  const row = (band: number) => Array.from(bands.shares.slice(band * 4, band * 4 + 4));

  // Without a checkout every file is a dependency; round (100–200 ms) too, JSON.parse is native.
  expect(row(0).map((x) => Number(x.toFixed(2)))).toEqual([0, 0.4, 0, 0]);
  expect(row(1).map((x) => Number(x.toFixed(2)))).toEqual([1, 0.6, 1, 1]);
  expect(row(2)).toEqual([0, 0, 0, 0]);
});
