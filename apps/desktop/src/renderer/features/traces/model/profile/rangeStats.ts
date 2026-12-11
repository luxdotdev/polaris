/**
 * Time in a Profile's selected range (DESIGN.md, Traces → Profile, "Profile layout and
 * scrubber"): each function's self and total time recomputed from the frames inside the range,
 * never filtered from the whole recording, and each origin's share for the legend.
 */
import type { ProfileDetail } from "@polaris/protocol";
import type { FlameLayout, FlameWindow } from "./flame.ts";
import type { Origin } from "./origin.ts";

/** Per node, its parent node (or -1) and whether an ancestor runs the same function. */
interface Nesting {
  readonly parent: Int32Array;
  readonly nested: Uint8Array;
}

const nestings = new WeakMap<FlameLayout, Nesting>();

/** Walks the layout's depth-first order once, keeping how often each function is open. */
const nestingOf = (layout: FlameLayout): Nesting => {
  const known = nestings.get(layout);

  if (known !== undefined) return known;
  const n = layout.order.length;
  const parent = new Int32Array(n).fill(-1);
  const nested = new Uint8Array(n);
  const open = new Map<number, number>();
  const stack: Array<number> = [];

  for (let p = 0; p < n; p++) {
    while (stack.length > 0 && (layout.after[stack.at(-1) ?? 0] ?? 0) <= p) {
      const left = layout.functionOf[layout.order[stack.pop() ?? 0] ?? 0] ?? -1;

      open.set(left, (open.get(left) ?? 1) - 1);
    }

    const node = layout.order[p] ?? 0;
    const fn = layout.functionOf[node] ?? -1;
    const up = stack.at(-1);

    parent[node] = up === undefined ? -1 : (layout.order[up] ?? -1);
    nested[node] = fn >= 0 && (open.get(fn) ?? 0) > 0 ? 1 : 0;
    open.set(fn, (open.get(fn) ?? 0) + 1);
    stack.push(p);
  }

  const result = { parent, nested };

  nestings.set(layout, result);

  return result;
};

export interface RangeStats {
  readonly window: FlameWindow;
  /** The range's length: what every share is a part of. */
  readonly durationMs: number;
  /** By hot function index: time spent in the function itself, within the range. */
  readonly selfMs: Float64Array;
  /** By hot function index: time with the function on the stack, counted once per stack. */
  readonly totalMs: Float64Array;
}

/**
 * Self and total time per function within `window`: each frame counts only the part inside the
 * range, a frame's self time is what its children don't cover there, and recursion counts once.
 */
export const rangeStats = (
  detail: Pick<ProfileDetail, "hotFunctions">,
  layout: FlameLayout,
  window: FlameWindow
): RangeStats => {
  const { parent, nested } = nestingOf(layout);
  const count = detail.hotFunctions.length;
  const selfMs = new Float64Array(count);
  const totalMs = new Float64Array(count);
  const { from, to } = window;

  for (let node = 0; node < layout.start.length; node++) {
    const inside = Math.min(layout.end[node] ?? 0, to) - Math.max(layout.start[node] ?? 0, from);

    if (inside <= 0) continue;
    const fn = layout.functionOf[node] ?? -1;
    const up = parent[node] ?? -1;
    const upFn = up < 0 ? -1 : (layout.functionOf[up] ?? -1);

    if (fn >= 0) selfMs[fn] = (selfMs[fn] ?? 0) + inside;

    if (upFn >= 0) selfMs[upFn] = (selfMs[upFn] ?? 0) - inside;

    if (fn >= 0 && nested[node] === 0) totalMs[fn] = (totalMs[fn] ?? 0) + inside;
  }

  return { window, durationMs: Math.max(0, to - from), selfMs, totalMs };
};

/** The functions with time in the range, most first by `by`, at most `limit`. */
export const hotInRange = (
  stats: RangeStats,
  by: "self" | "total",
  limit: number
): ReadonlyArray<number> => {
  const times = by === "self" ? stats.selfMs : stats.totalMs;
  const other = by === "self" ? stats.totalMs : stats.selfMs;
  const shown: Array<number> = [];

  // Frames ending exactly at an edge can leave float dust; a microsecond is below any sample.
  for (let fn = 0; fn < times.length; fn++) if ((times[fn] ?? 0) > 1e-3) shown.push(fn);

  shown.sort((a, b) => (times[b] ?? 0) - (times[a] ?? 0) || (other[b] ?? 0) - (other[a] ?? 0));

  return shown.slice(0, limit);
};

/** Self time per origin within the range; shares are of the range's length (gaps included). */
export const originTimes = (
  stats: RangeStats,
  origins: ReadonlyArray<Origin>
): Readonly<Record<Origin, number>> => {
  const times = { own: 0, dependency: 0, runtime: 0, idle: 0 };

  stats.selfMs.forEach((ms, fn) => {
    times[origins[fn] ?? "runtime"] += Math.max(0, ms);
  });

  return times;
};
