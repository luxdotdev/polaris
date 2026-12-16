// Portions adapted from pingdotgg/t3code@9422b58c8e340a8db3316451be6dd67af7e23b96 (MIT)
// apps/mobile/src/lib/layout.ts (deriveLayout) and apps/mobile/src/lib/reserved-regions.ts
/**
 * The iPhone Duo's posture (DESIGN.md, iPhone Duo): one pane, two halves (side by side when wide,
 * stacked when tall), or half-folded with a top and a bottom half (D7, D8). Pure, and laid out
 * from the window's metrics (ADR 0146); the hinge's status only tells a half fold from an open one.
 */
import type { Hinge } from "expo-hinge";
import { Schema } from "effect";
import { type Edges, edgeInsets } from "./edges.ts";

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

const RectFields = {
  x: Schema.Number,
  y: Schema.Number,
  width: Schema.Number,
  height: Schema.Number,
};

const ReservedRegionSchema = Schema.Struct({
  kind: Schema.Literals(["division", "occlusion"]),
  ...RectFields,
});

export type ReservedRegion = typeof ReservedRegionSchema.Type;

const LayoutMetricsSchema = Schema.Struct({
  width: Schema.Number,
  height: Schema.Number,
  /** Absent until the device has said whether it has a hinge (at most 0.25 s). */
  hasHinge: Schema.optional(Schema.Boolean),
  horizontalSizeClass: Schema.Literals(["compact", "regular"]),
  verticalBarEdge: Schema.Literals(["none", "left", "right"]),
  safeArea: Schema.Struct({
    top: Schema.Number,
    bottom: Schema.Number,
    left: Schema.Number,
    right: Schema.Number,
  }),
  reservedRegions: Schema.Array(ReservedRegionSchema),
});

/** What `modules/polaris-hinge`'s full-screen view reports, in points. */
export type LayoutMetrics = typeof LayoutMetricsSchema.Type;

/** Reads the native view's event: none when it isn't a report. */
export const decodeMetrics = Schema.decodeUnknownOption(LayoutMetricsSchema);

export type Posture =
  | { readonly kind: "folded" }
  | {
      readonly kind: "unfolded";
      readonly first: Rect;
      readonly second: Rect;
      readonly division: Rect;
    }
  | {
      readonly kind: "halfFolded";
      readonly top: Rect;
      readonly bottom: Rect;
      readonly division: Rect;
    };

export const FOLDED: Posture = { kind: "folded" };

/** UIKit keeps two columns from here, in a regular-width window (T3 Code's breakpoint). */
export const TWO_PANES_MIN_WIDTH = 600;

const usableWidth = (metrics: LayoutMetrics) =>
  metrics.width - metrics.safeArea.left - metrics.safeArea.right;

const roomForTwo = (metrics: LayoutMetrics) =>
  metrics.horizontalSizeClass === "regular" && usableWidth(metrics) >= TWO_PANES_MIN_WIDTH;

/** The fold: a division across at least half the window, upright or lying. */
const foldOf = (metrics: LayoutMetrics): Rect | undefined => {
  const fold = metrics.reservedRegions.find(
    (region) =>
      region.kind === "division" &&
      (region.height >= metrics.height / 2 || region.width >= metrics.width / 2)
  );

  return fold && { x: fold.x, y: fold.y, width: fold.width, height: fold.height };
};

const split = (metrics: LayoutMetrics, division: Rect) => {
  const vertical = division.height >= division.width;

  const before: Rect = vertical
    ? { x: 0, y: 0, width: division.x, height: metrics.height }
    : { x: 0, y: 0, width: metrics.width, height: division.y };

  const after: Rect = vertical
    ? {
        x: division.x + division.width,
        y: 0,
        width: metrics.width - division.x - division.width,
        height: metrics.height,
      }
    : {
        x: 0,
        y: division.y + division.height,
        width: metrics.width,
        height: metrics.height - division.y - division.height,
      };

  const fits = [before, after].every((r) => r.width > 0 && r.height > 0);

  return { vertical, before, after, fits };
};

/**
 * Two halves meeting in the middle, with no gap: side by side across the usable width of a wide
 * window, one above the other in a tall one, where the crease runs across (MR-3b).
 */
const halves = (metrics: LayoutMetrics): Posture => {
  if (metrics.height > metrics.width) {
    const middle = Math.round(metrics.height / 2);

    return {
      kind: "unfolded",
      first: { x: 0, y: 0, width: metrics.width, height: middle },
      second: { x: 0, y: middle, width: metrics.width, height: metrics.height - middle },
      division: { x: 0, y: middle, width: metrics.width, height: 0 },
    };
  }

  const middle = Math.round(metrics.safeArea.left + usableWidth(metrics) / 2);

  return {
    kind: "unfolded",
    first: { x: 0, y: 0, width: middle, height: metrics.height },
    second: { x: middle, y: 0, width: metrics.width - middle, height: metrics.height },
    division: { x: middle, y: 0, width: 0, height: metrics.height },
  };
};

/**
 * Half-folded over a lying fold: the top and bottom halves. Otherwise two panes wherever a
 * regular-width window has 600pt of usable width, the first ending at the fold if there is one;
 * the Duo reports no fold when open, so the halves meet in the middle. Else one pane.
 */
export const postureOf = (metrics: LayoutMetrics | null, hinge: Hinge | null): Posture => {
  if (metrics === null) return FOLDED;

  const division = foldOf(metrics);

  if (division !== undefined) {
    const { vertical, before, after, fits } = split(metrics, division);

    if (fits && hinge?.status === "partiallyOpen" && !vertical)
      return { kind: "halfFolded", top: before, bottom: after, division };

    if (fits && roomForTwo(metrics))
      return { kind: "unfolded", first: before, second: after, division };
  }

  return roomForTwo(metrics) ? halves(metrics) : FOLDED;
};

/** A posture forced in a development build (`-polarisDevPosture`), for simulators without a hinge. */
export const DevPosture = Schema.Literals(["unfolded", "halfFolded"]);

export type DevPosture = typeof DevPosture.Type;

/**
 * The posture a development build forces at this window size: two halves side by side, or a top
 * and a bottom half, whatever the width, so a narrow simulator shows them too.
 */
export const devPosture = (
  posture: DevPosture,
  size: { readonly width: number; readonly height: number }
): Posture => {
  if (posture === "unfolded") {
    const middle = Math.round(size.width / 2);

    return {
      kind: "unfolded",
      first: { x: 0, y: 0, width: middle, height: size.height },
      second: { x: middle, y: 0, width: size.width - middle, height: size.height },
      division: { x: middle, y: 0, width: 0, height: size.height },
    };
  }

  const middle = Math.round(size.height / 2);

  return {
    kind: "halfFolded",
    top: { x: 0, y: 0, width: size.width, height: middle },
    bottom: { x: 0, y: middle, width: size.width, height: size.height - middle },
    division: { x: 0, y: middle, width: size.width, height: 0 },
  };
};

/** The sensor housings and other occlusions the window reports. */
export const occlusionsOf = (metrics: LayoutMetrics | null): ReadonlyArray<Rect> =>
  (metrics?.reservedRegions ?? [])
    .filter((region) => region.kind === "occlusion")
    .map(({ x, y, width, height }) => ({ x, y, width, height }));

/** Under half a point of overlap is rounding, not an occlusion. */
const SLIVER = 0.5;

const clearOf = (rect: Rect, edges: Edges, occlusion: Rect): Edges => {
  const left = Math.max(rect.x + edges.left, occlusion.x);
  const right = Math.min(rect.x + rect.width - edges.right, occlusion.x + occlusion.width);
  const top = Math.max(rect.y + edges.top, occlusion.y);
  const bottom = Math.min(rect.y + rect.height - edges.bottom, occlusion.y + occlusion.height);

  if (right - left <= SLIVER || bottom - top <= SLIVER) return edges;

  // Grow the one edge that clears the overlap for the least area lost.
  const grow = [
    { edge: "top", by: bottom - rect.y, across: rect.width },
    { edge: "bottom", by: rect.y + rect.height - top, across: rect.width },
    { edge: "left", by: right - rect.x, across: rect.height },
    { edge: "right", by: rect.x + rect.width - left, across: rect.height },
  ] as const;

  const lost = (g: (typeof grow)[number]) => (g.by - edges[g.edge]) * g.across;
  const least = grow.reduce((a, b) => (lost(b) < lost(a) ? b : a));

  return { ...edges, [least.edge]: Math.ceil(least.by) };
};

/**
 * The insets a pane keeps clear of: the window's safe area on the edges it touches, grown past
 * any occlusion still inside it (the safe area doesn't always cover a rotated sensor housing).
 */
export const paneInsets = (
  rect: Rect,
  window: { readonly width: number; readonly height: number },
  insets: Edges,
  occlusions: ReadonlyArray<Rect>
): Edges =>
  occlusions.reduce(
    (edges, occlusion) => clearOf(rect, edges, occlusion),
    edgeInsets(rect, window, insets)
  );
