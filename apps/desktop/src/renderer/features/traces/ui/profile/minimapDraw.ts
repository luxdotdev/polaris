/**
 * Paints the minimap's bands (DESIGN.md, Traces → Profile, "Profile layout and scrubber"): the
 * runtime, dependencies and the checkout's code stacked from the bottom in their strongest
 * `flame-*` fills, one column per bucket. The window and handles are DOM over it, so scrubbing
 * never repaints the canvas.
 */
import { BANDS, type MinimapBands } from "../../model/profile/minimap.ts";
import { type Palette, swatchOf } from "./flameDraw.ts";

/** Paints `bands` on `canvas` at its CSS size; allocates nothing per column. */
export const drawMinimap = (canvas: HTMLCanvasElement, palette: Palette, bands: MinimapBands) => {
  const ratio = window.devicePixelRatio || 1;
  const { width, height } = canvas.getBoundingClientRect();
  const context = canvas.getContext("2d");

  if (context === null || width === 0 || height === 0) return;

  if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
  }

  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.clearRect(0, 0, width, height);
  const { buckets, shares } = bands;
  const column = width / buckets;

  // Top to bottom: each band's fill covers its share and every band under it.
  for (let band = BANDS.length - 1; band >= 0; band--) {
    context.fillStyle = swatchOf(palette, BANDS[band] ?? "runtime");

    for (let b = 0; b < buckets; b++) {
      let stacked = 0;

      for (let under = 0; under <= band; under++) stacked += shares[under * buckets + b] ?? 0;
      const h = Math.min(1, stacked) * height;

      if (h > 0) context.fillRect(b * column, height - h, column + 0.5, h);
    }
  }
};
