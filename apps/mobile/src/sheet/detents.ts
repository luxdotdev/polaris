/**
 * A sheet's detents as the native form sheet takes them (ADR 0145): our named and point heights
 * turned into ascending fractions of the tallest a sheet may be in this window.
 */

/**
 * A resting height: `medium` (MX-H's 540 of 852, about five eighths of the window), `large` (the
 * tallest, under the status bar), or a height in points.
 */
export type Detent = "medium" | "large" | number;

export interface SheetRoom {
  /** The window's height. */
  readonly height: number;
  /** The safe area's top inset; a large sheet stops this far plus a gap below the top. */
  readonly topInset: number;
}

export const DEFAULT_DETENTS: readonly Detent[] = ["medium", "large"];

/** MX-H's medium detent: 540pt of an 852pt window. */
export const MEDIUM_FRACTION = 540 / 852;

/** The gap iOS leaves between the status bar and a large sheet. */
export const LARGE_GAP = 10;

/** The tallest a sheet may be in this room: iOS's large detent. */
export const maxHeight = (room: SheetRoom): number =>
  Math.max(0, room.height - room.topInset - LARGE_GAP);

const heightOf = (detent: Detent, room: SheetRoom): number => {
  const max = maxHeight(room);

  if (detent === "large") return max;

  if (detent === "medium") return Math.min(max, Math.round(room.height * MEDIUM_FRACTION));

  return Math.min(max, Math.max(0, detent));
};

/** The detents' heights in this room, ascending, without duplicates or empty ones. */
export const detentHeights = (detents: readonly Detent[], room: SheetRoom): number[] => {
  const heights: number[] = [];

  for (const detent of detents) {
    const height = heightOf(detent, room);

    if (height > 0 && !heights.includes(height)) heights.push(height);
  }

  return heights.sort((a, b) => a - b);
};

/**
 * The detents as `sheetAllowedDetents` wants them: ascending fractions of the large detent, which
 * is 1. A room with no height yet still gets one detent, the tallest.
 */
export const detentFractions = (detents: readonly Detent[], room: SheetRoom): number[] => {
  const max = maxHeight(room);

  const fractions = detentHeights(detents, room).map(
    (height) => Math.round((height / max) * 1000) / 1000
  );

  return max === 0 || fractions.length === 0 ? [1] : fractions;
};
