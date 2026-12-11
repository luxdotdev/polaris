/**
 * The Profile's selected range (DESIGN.md, Traces → Profile, "Profile layout and scrubber"): how
 * the minimap's handles and window move by pointer and keyboard, where they sit in pixels, and how
 * the range and the time axis read.
 */
import type { FlameWindow } from "./flame.ts";
import { MIN_RANGE_MS, panned } from "./flame.ts";

/** The narrowest the window draws, however short the range. */
export const MIN_WINDOW_PX = 14;

/** What the scrubber moves: the left handle, the window as a whole, or the right handle. */
export type Grip = "start" | "window" | "end";

/** The shortest range the handles leave: the chart zoom's minimum, or the whole of a shorter one. */
export const leastMs = (total: number) => Math.min(MIN_RANGE_MS, total);

const clamp = (n: number, low: number, high: number) => Math.min(high, Math.max(low, n));

/** Whether `window` shows all of a `total`-long recording. */
export const isWhole = (window: FlameWindow, total: number) =>
  window.from <= 1e-6 && window.to >= total - 1e-6;

/** `grip` moved by `ms`, kept inside [0, total] with the handles at least `leastMs` apart. */
export const moved = (window: FlameWindow, grip: Grip, ms: number, total: number): FlameWindow => {
  const least = leastMs(total);

  if (grip === "window") return panned(window, ms, total);

  if (grip === "start") {
    const to = clamp(window.to, least, total);

    return { from: clamp(window.from + ms, 0, to - least), to };
  }

  const from = clamp(window.from, 0, total - least);

  return { from, to: clamp(window.to + ms, from + least, total) };
};

/** `grip` sent to the recording's start or end (Home, End). */
export const sentTo = (
  window: FlameWindow,
  grip: Grip,
  end: "start" | "end",
  total: number
): FlameWindow => moved(window, grip, end === "start" ? -total : total, total);

/**
 * The scrubber's keyboard: ← → step 1% of the recording, ⇧← → 10%, Home and End go to the
 * ends, 0 shows it all. Undefined for any other key.
 */
export const scrubKey = (
  key: string,
  shift: boolean,
  grip: Grip,
  window: FlameWindow,
  total: number
): FlameWindow | undefined => {
  const step = total * (shift ? 0.1 : 0.01);

  switch (key) {
    case "ArrowLeft":
      return moved(window, grip, -step, total);
    case "ArrowRight":
      return moved(window, grip, step, total);
    case "Home":
      return sentTo(window, grip, "start", total);
    case "End":
      return sentTo(window, grip, "end", total);
    case "0":
      return { from: 0, to: total };
    default:
      return undefined;
  }
};

/** The window's inner edges in pixels: the range itself, widened about its middle to 14px. */
export const windowPx = (window: FlameWindow, total: number, width: number) => {
  const scale = width / Math.max(total, 1e-9);
  const left = window.from * scale;
  const right = window.to * scale;

  if (right - left >= MIN_WINDOW_PX || width < MIN_WINDOW_PX) return { left, right };
  const middle = clamp((left + right) / 2, MIN_WINDOW_PX / 2, width - MIN_WINDOW_PX / 2);

  return { left: middle - MIN_WINDOW_PX / 2, right: middle + MIN_WINDOW_PX / 2 };
};

const trimmed = (n: number, digits: number) => Number(n.toFixed(digits)).toString();

/** Decimals that split `span` (in the label's unit) into at least five steps, at most six. */
const digitsFor = (span: number, least: number) =>
  span <= 0 ? least : Math.min(6, Math.max(least, Math.ceil(Math.log10(5 / span))));

/**
 * A time on the recording: "212.1 s", "358 s", "640 ms"; precise enough to tell apart times
 * `span` ms apart (a handle's label in a narrow range).
 */
export const timeLabel = (ms: number, total: number, span = total): string => {
  if (total < 1000) return `${trimmed(ms, digitsFor(span, 0))} ms`;
  const base = total >= 100_000 && Number.isInteger(ms / 1000) ? 0 : 1;

  return `${trimmed(ms / 1000, digitsFor(span / 1000, base))} s`;
};

/** The recording's length after "of": "358 s", "12.4 s", "840 ms". */
export const totalLabel = (total: number): string =>
  total < 1000 ? `${Math.round(total)} ms` : `${trimmed(total / 1000, total >= 100_000 ? 0 : 1)} s`;

/** The range in one unit, precise enough to tell its ends apart: "41.2–118.6 s", "3.26–3.90 s". */
export const windowLabel = ({ from, to }: FlameWindow): string => {
  if (to < 1000) {
    const digits = digitsFor(to - from, 0);

    return `${from.toFixed(digits)}–${to.toFixed(digits)} ms`.replace(/\.0+(?=[–\s])/g, "");
  }

  const digits = digitsFor((to - from) / 1000, to - from < 1000 ? 2 : 1);

  return `${(from / 1000).toFixed(digits)}–${(to / 1000).toFixed(digits)} s`.replace(
    /\.0+(?=[–\s])/g,
    ""
  );
};

/** Round steps for the time axis, in ms. */
const STEPS = [
  1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10_000, 15_000, 30_000, 60_000, 120_000,
  300_000, 600_000, 1_200_000, 1_800_000, 3_600_000,
];

/** Ticks at least this far apart, and kept this far from the total at the right edge. */
const TICK_GAP_PX = 150;

const END_GAP_PX = 56;

export interface Tick {
  readonly ms: number;
  readonly label: string;
}

/**
 * The axis under the minimap: 0, then a round step at least 150px apart, then the total at the
 * right edge (a step too close to it is left out).
 */
export const axisTicks = (total: number, width: number): ReadonlyArray<Tick> => {
  if (total <= 0 || width <= 0) return [];
  const scale = width / total;
  const step = STEPS.find((s) => s * scale >= TICK_GAP_PX) ?? total;
  const ticks: Array<Tick> = [];

  for (let ms = 0; (total - ms) * scale >= END_GAP_PX; ms += step)
    ticks.push({ ms, label: timeLabel(ms, total) });

  ticks.push({ ms: total, label: totalLabel(total) });

  return ticks;
};

/** Ruler ticks at least this far apart (Paper P1: six across a 782px chart). */
const RULER_GAP_PX = 130;

/**
 * The flame chart's ruler: evenly spaced times across the shown window, each read precisely
 * enough to tell it from the next. `x` is the tick's offset in px.
 */
export const rulerTicks = (
  window: FlameWindow,
  total: number,
  width: number
): ReadonlyArray<Tick & { readonly x: number }> => {
  if (width <= 0 || window.to <= window.from) return [];
  const count = Math.max(2, Math.floor(width / RULER_GAP_PX));
  const step = (window.to - window.from) / count;
  const ticks: Array<Tick & { readonly x: number }> = [];

  for (let i = 0; i < count; i++) {
    const ms = window.from + i * step;

    ticks.push({ ms, x: (i * width) / count, label: timeLabel(ms, total, step * 5) });
  }

  return ticks;
};
