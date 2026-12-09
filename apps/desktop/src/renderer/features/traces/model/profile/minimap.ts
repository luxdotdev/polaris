/**
 * The minimap's bands (DESIGN.md, Traces → Profile, "Profile layout and scrubber"): the whole
 * recording cut into equal buckets, each holding the share of its time spent in the checkout's
 * code, dependencies and the runtime. Computed once per Profile; drawing only reads it.
 */
import type { FlameLayout } from "./flame.ts";
import type { Origin } from "./origin.ts";

/** The bands bottom to top; idle is the ground left above them. */
export const BANDS = ["runtime", "dependency", "own"] as const satisfies ReadonlyArray<Origin>;

export const BUCKETS = 480;

export interface MinimapBands {
  readonly buckets: number;
  /** `BANDS.length` rows of `buckets` shares, 0 to 1, row by row. */
  readonly shares: Float32Array;
}

const BAND_OF: Record<Origin, number> = { runtime: 0, dependency: 1, own: 2, idle: -1 };

/** Adds `sign` × the part of [from, to) in each bucket to band `band`'s row. */
const spread = (
  into: Float64Array,
  band: number,
  from: number,
  to: number,
  sign: number,
  size: number,
  buckets: number
) => {
  if (band < 0 || to <= from) return;
  const first = Math.max(0, Math.floor(from / size));
  const last = Math.min(buckets - 1, Math.floor(to / size));
  const row = band * buckets;

  for (let b = first; b <= last; b++) {
    const inside = Math.min(to, (b + 1) * size) - Math.max(from, b * size);

    if (inside > 0) into[row + b] = (into[row + b] ?? 0) + sign * inside;
  }
};

/** Each bucket's self time by band, as a share of the bucket; `total` is the recording's length. */
export const minimapBands = (
  layout: FlameLayout,
  origins: ReadonlyArray<Origin>,
  total: number,
  buckets = BUCKETS
): MinimapBands => {
  const size = Math.max(total, 1e-9) / buckets;
  const times = new Float64Array(BANDS.length * buckets);
  const parentOf = new Int32Array(layout.order.length).fill(-1);
  const open: Array<number> = [];

  // Self time is a frame's span less its children's: add each frame, take it from its parent.
  for (let p = 0; p < layout.order.length; p++) {
    while (open.length > 0 && (layout.after[open.at(-1) ?? 0] ?? 0) <= p) open.pop();
    const node = layout.order[p] ?? 0;
    const up = open.at(-1);

    parentOf[node] = up === undefined ? -1 : (layout.order[up] ?? -1);
    open.push(p);
  }

  const bandOf = (node: number) => BAND_OF[origins[layout.functionOf[node] ?? -1] ?? "runtime"];

  for (let node = 0; node < layout.order.length; node++) {
    const from = layout.start[node] ?? 0;
    const to = Math.min(layout.end[node] ?? 0, total);
    const up = parentOf[node] ?? -1;

    spread(times, bandOf(node), from, to, 1, size, buckets);

    if (up >= 0) spread(times, bandOf(up), from, to, -1, size, buckets);
  }

  const shares = new Float32Array(times.length);

  for (let i = 0; i < times.length; i++)
    shares[i] = Math.min(1, Math.max(0, (times[i] ?? 0) / size));

  return { buckets, shares };
};
