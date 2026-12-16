/** The colour pairs visualization draws, measured by theme/contrast.test.ts. */
import { type ColourPair, onAnySurface } from "../theme/pairs.ts";
import { DECORATION, DIVIDER } from "../theme/reasons.ts";

const VISUALIZATION_CARD = "visualization/VisualizationCard.tsx";

export const VISUALIZATION_PAIRS: ReadonlyArray<ColourPair> = [
  ...onAnySurface(VISUALIZATION_CARD, "text", "text", ["textStrong", "textSubtle", "textDefault"]),
  ...onAnySurface(VISUALIZATION_CARD, "the chevron", "exempt", ["textFaint"], {
    reason: DECORATION,
  }),
  ...onAnySurface(VISUALIZATION_CARD, "the fade over the frame", "exempt", ["panel"], {
    reason: DECORATION,
  }),
  ...onAnySurface(VISUALIZATION_CARD, "a revision's bar", "symbol", ["textSubtle"]),
  ...onAnySurface(VISUALIZATION_CARD, "dividers", "exempt", ["hairline"], { reason: DIVIDER }),
];
