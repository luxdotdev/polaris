/**
 * The Output lane's geometry (DESIGN.md, Output): a 240px rail while
 * collapsed; open, a panel the user resizes from its left edge, by default
 * 80% of what Intent's 448px used to leave it. In a lane too narrow for two
 * columns, a 44px strip while collapsed and an overlay over Intent while open.
 */
import { Data } from "effect";

/** The collapsed rail; toasts clear it (`--toast-inset-right`). */
export const RAIL_WIDTH = 240;

/** The narrowest open panel: a diff line keeps its gutter and some text. */
export const MIN_WIDTH = 360;

/** Intent never gets narrower than this; the panel gives way first. */
export const INTENT_MIN = 320;

/** The gap between Intent and Output. */
const GAP = 8;

/** What Intent and the gap beside it always keep of the lane. */
const INTENT_SHARE = INTENT_MIN + GAP;

/** The collapsed strip in a narrow lane: one 28px icon button and its margins. */
export const STRIP_WIDTH = 44;

/** Below this lane width (a window of about 1000px) two columns no longer fit. */
export const OVERLAY_BELOW = INTENT_SHARE + MIN_WIDTH;

/** What an overlay always leaves of Intent, to show what it covers and to click it away. */
export const OVERLAY_PEEK = 48;

/** A lane not laid out yet (0px) counts as wide. */
export const isNarrow = (available: number) => available > 0 && available < OVERLAY_BELOW;

/** How Output shows: collapsed or open, beside Intent or, in a narrow lane, over it. */
export type OutputView = Data.TaggedEnum<{
  Rail: object;
  Strip: object;
  Column: object;
  Overlay: object;
}>;

export const OutputView = Data.taggedEnum<OutputView>();

export const outputViewOf = (input: {
  readonly shown: boolean;
  readonly narrow: boolean;
}): OutputView => {
  if (input.narrow) return input.shown ? OutputView.Overlay() : OutputView.Strip();

  return input.shown ? OutputView.Column() : OutputView.Rail();
};

/** The Intent width the old layout fixed; the default panel is 80% of what it left. */
const OLD_INTENT = 448;

const DEFAULT_SHARE = 0.8;

/** The default panel width as CSS, for when the user hasn't dragged it. */
export const DEFAULT_WIDTH_CSS = `calc((100% - ${OLD_INTENT}px) * ${DEFAULT_SHARE})`;

/** The default panel width in a lane `available` px wide (Intent and Output together). */
export const defaultWidth = (available: number) =>
  clampWidth(Math.round((available - OLD_INTENT) * DEFAULT_SHARE), available);

/** A width the panel can take in a lane `available` px wide. */
export const clampWidth = (width: number, available: number) =>
  Math.round(Math.max(MIN_WIDTH, Math.min(width, available - INTENT_SHARE)));

/** The stored width as CSS: clamped again live, since the window may have shrunk since. */
export const widthCss = (width: number | null) =>
  width === null
    ? `max(${MIN_WIDTH}px, ${DEFAULT_WIDTH_CSS})`
    : `clamp(${MIN_WIDTH}px, ${width}px, calc(100% - ${INTENT_SHARE}px))`;

/** The default overlay's width in a lane `available` px wide. */
export const defaultOverlayWidth = (available: number) =>
  clampOverlay(available * DEFAULT_SHARE, available);

/** A width the overlay can take in a lane `available` px wide. */
export const clampOverlay = (width: number, available: number) =>
  Math.round(Math.max(MIN_WIDTH, Math.min(width, available - OVERLAY_PEEK)));

/** The overlay's width as CSS; it shares the column's stored width. */
export const overlayCss = (width: number | null) =>
  `clamp(${MIN_WIDTH}px, ${width === null ? `${DEFAULT_SHARE * 100}%` : `${width}px`}, calc(100% - ${OVERLAY_PEEK}px))`;

/** How far a keyboard arrow moves the edge. */
export const KEY_STEP = 16;
