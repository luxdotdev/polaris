import { expect, test } from "bun:test";
import { panned, zoomed } from "./flame.ts";
import {
  axisTicks,
  moved,
  rulerTicks,
  scrubKey,
  timeLabel,
  totalLabel,
  windowLabel,
  windowPx,
} from "./range.ts";

const TOTAL = 358_000;

test.each([
  // [key, shift, grip, expected window] from 41.2–118.6 s
  ["ArrowRight", false, "start", { from: 44_780, to: 118_600 }],
  ["ArrowLeft", false, "end", { from: 41_200, to: 115_020 }],
  ["ArrowRight", true, "window", { from: 77_000, to: 154_400 }],
  ["ArrowLeft", true, "window", { from: 5400, to: 82_800 }],
  ["Home", false, "start", { from: 0, to: 118_600 }],
  ["End", false, "end", { from: 41_200, to: TOTAL }],
  ["Home", false, "window", { from: 0, to: 77_400 }],
  ["End", false, "window", { from: 280_600, to: TOTAL }],
  ["0", false, "start", { from: 0, to: TOTAL }],
] as const)("%s (shift %p) on the %s grip moves to %o", (key, shift, grip, expected) => {
  const next = scrubKey(key, shift, grip, { from: 41_200, to: 118_600 }, TOTAL);

  expect(next?.from).toBeCloseTo(expected.from, 6);
  expect(next?.to).toBeCloseTo(expected.to, 6);
});

test("other keys are left to the page", () => {
  expect(scrubKey("Tab", false, "start", { from: 0, to: 10 }, 100)).toBeUndefined();
});

test("a handle stops short of the other, and the window stays inside the recording", () => {
  const narrow = { from: 100_000, to: 101_000 };
  const pushed = moved(narrow, "start", 50_000, TOTAL);

  expect(pushed.from).toBeLessThan(pushed.to);
  expect(pushed.to - pushed.from).toBeCloseTo(0.01, 6);
  expect(moved(narrow, "end", -50_000, TOTAL).to).toBeGreaterThan(narrow.from);
  expect(moved(narrow, "window", 1e9, TOTAL)).toEqual({ from: TOTAL - 1000, to: TOTAL });
  expect(moved(narrow, "start", -1e9, TOTAL).from).toBe(0);
});

test("a short range keeps a 14px window about its middle, never past the track", () => {
  // 2.7 s of 358 s across 628px is under 5px.
  const { left, right } = windowPx({ from: 212_100, to: 214_800 }, TOTAL, 628);
  const middle = ((212_100 + 214_800) / 2 / TOTAL) * 628;

  expect(right - left).toBe(14);
  expect((left + right) / 2).toBeCloseTo(middle, 6);
  expect(windowPx({ from: TOTAL - 100, to: TOTAL }, TOTAL, 628)).toEqual({ left: 614, right: 628 });
  expect(windowPx({ from: 41_200, to: 118_600 }, TOTAL, 1126).left).toBeCloseTo(129.58, 1);
});

test("the range, total and handle times read in one unit, as precise as the range needs", () => {
  expect(windowLabel({ from: 41_200, to: 118_600 })).toBe("41.2–118.6 s");
  expect(windowLabel({ from: 3260, to: 3900 })).toBe("3.26–3.90 s");
  expect(windowLabel({ from: 2000, to: 4800 })).toBe("2–4.8 s");
  expect(windowLabel({ from: 60, to: 700 })).toBe("60–700 ms");
  expect(totalLabel(358_000)).toBe("358 s");
  expect(totalLabel(12_400)).toBe("12.4 s");
  expect(timeLabel(212_100, TOTAL)).toBe("212.1 s");
});

test.each([
  [{ from: 41_200, to: 41_200.358 }, "41.20000–41.20036 s"],
  [{ from: 0, to: 0.358 }, "0–0.36 ms"],
  [{ from: 12.5, to: 12.53 }, "12.500–12.530 ms"],
] as const)("a fine range %o still reads two different ends: %s", (window, label) => {
  expect(windowLabel(window)).toBe(label);
});

test("handle times are as precise as the range between them", () => {
  const span = 0.358;

  expect(timeLabel(41_200, TOTAL, span)).toBe("41.2 s");
  expect(timeLabel(41_200.358, TOTAL, span)).toBe("41.20036 s");
  expect(timeLabel(0.358, 840, span)).toBe("0.36 ms");
});

/** Zooms all the way in about `at`: what the flame chart's wheel ends on. */
const zoomedIn = (at: number) => {
  let window = { from: 0, to: TOTAL };

  for (let i = 0; i < 60; i++) window = zoomed(window, 0.5, at, TOTAL);

  return window;
};

const inside = (window: { from: number; to: number }) => {
  expect(window.from).toBeGreaterThanOrEqual(0);
  expect(window.to).toBeLessThanOrEqual(TOTAL);
  expect(window.to - window.from).toBeGreaterThan(0);
};

test.each([
  ["start", 0, "Home"],
  ["end", TOTAL, "End"],
] as const)(
  "zoomed in at the %s, a handle sent there and a pan keep the range inside",
  (grip, at, key) => {
    const zoom = zoomedIn(at);
    const length = zoom.to - zoom.from;

    expect(length).toBeLessThan(1);
    const sent = scrubKey(key, false, grip, zoom, TOTAL);

    expect(sent).toEqual(zoom);
    inside(sent ?? zoom);
    const back = panned(sent ?? zoom, at === 0 ? 5 : -5, TOTAL);

    inside(back);
    expect(back.to - back.from).toBeCloseTo(length, 9);
    // The other handle sent to the far end still leaves a narrow, valid range.
    const other = scrubKey(key, false, grip === "start" ? "end" : "start", zoom, TOTAL);

    inside(other ?? zoom);
  }
);

test("the axis steps round and at least 150px apart, ending on the total", () => {
  expect(axisTicks(TOTAL, 1126).map((t) => t.label)).toEqual([
    "0 s",
    "60 s",
    "120 s",
    "180 s",
    "240 s",
    "300 s",
    "358 s",
  ]);
  expect(axisTicks(12_400, 1126).map((t) => t.label)).toEqual([
    "0 s",
    "2 s",
    "4 s",
    "6 s",
    "8 s",
    "10 s",
    "12.4 s",
  ]);
  // A step too close to the total is left out rather than drawn under it.
  expect(axisTicks(TOTAL, 628).map((t) => t.label)).toEqual(["0 s", "120 s", "240 s", "358 s"]);
});

test("the ruler reads the shown window, each tick distinct however far zoomed in", () => {
  // Paper P1: 41.2–118.6 s across a 782px chart.
  expect(rulerTicks({ from: 41_200, to: 118_600 }, TOTAL, 782).map((t) => t.label)).toEqual([
    "41.2 s",
    "54.1 s",
    "67 s",
    "79.9 s",
    "92.8 s",
    "105.7 s",
  ]);
  const fine = rulerTicks({ from: 41_200, to: 41_200.358 }, TOTAL, 782).map((t) => t.label);

  expect(fine).toHaveLength(6);
  expect(new Set(fine).size).toBe(fine.length);
});
