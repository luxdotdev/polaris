/** The colour pairs starChart draws, measured by theme/contrast.test.ts. */
import { type ColourPair, onAnySurface, pairsOf } from "../theme/pairs.ts";
import { BESIDE_WORDS } from "../theme/reasons.ts";

const DOT_CHART = "starChart/DotChart.tsx";

const GALLERY = "starChart/Gallery.tsx";

const STAR_LEGEND = "starChart/StarLegend.tsx";

const WAVE_CHART = "starChart/WaveChart.tsx";

const GLYPH = "starChart/glyph.tsx";

export const STAR_CHART_PAIRS: ReadonlyArray<ColourPair> = [
  ...onAnySurface(DOT_CHART, "text", "text", ["textSubtle"]),
  ...pairsOf(DOT_CHART, "a working star's ground", "exempt", ["textDefault@4d"], ["raised"], {
    reason: "the ground its dither moves on; the dither is the mark",
  }),
  ...onAnySurface(DOT_CHART, "a star's state, a waiting one's ring included", "symbol", [
    "needsYouText",
    "failed",
    "textDefault",
    "textSubtle",
  ]),
  ...onAnySurface(DOT_CHART, "the selected star's ring", "symbol", ["textStrong"]),
  ...onAnySurface(GALLERY, "text", "text", ["textSubtle", "textDefault"]),
  ...onAnySurface(STAR_LEGEND, "text", "text", ["textDefault", "textSubtle"]),
  ...onAnySurface(STAR_LEGEND, "the legend's swatches", "exempt", ["needsYouText", "failed"], {
    reason: BESIDE_WORDS,
  }),
  ...onAnySurface(WAVE_CHART, "text", "text", ["textSubtle"]),
  ...onAnySurface(WAVE_CHART, "marks", "symbol", ["textDefault"]),
  ...onAnySurface(GLYPH, "text", "text", ["textDefault"]),
  ...onAnySurface(GLYPH, "marks", "symbol", ["textDefault", "failed", "textStrong"]),
  ...onAnySurface(GLYPH, "a star's state", "symbol", ["needsYouText", "textSubtle"]),
  ...onAnySurface(GLYPH, "a hollow star's fill", "exempt", ["panel"], {
    reason: "the hollow inside a ring; the ring is the mark",
  }),
];
