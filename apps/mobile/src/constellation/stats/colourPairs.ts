/** The colour pairs constellation/stats draws, measured by theme/contrast.test.ts. */
import { type ColourPair, onAnySurface, pairsOf } from "../../theme/pairs.ts";
import { COUNTED, DECORATION } from "../../theme/reasons.ts";

const COMPLETION_CARD = "constellation/stats/CompletionCard.tsx";

const STATS_SHEET = "constellation/stats/StatsSheet.tsx";

const PARTS = "constellation/stats/parts.tsx";

export const CONSTELLATION_STATS_PAIRS: ReadonlyArray<ColourPair> = [
  ...onAnySurface(COMPLETION_CARD, "text", "text", ["textStrong", "textSubtle", "textDefault"]),
  ...onAnySurface(COMPLETION_CARD, "marks", "symbol", ["textDefault"]),
  ...pairsOf(COMPLETION_CARD, "the primary action, filled", "text", ["ground"], ["textStrong"]),
  ...onAnySurface(COMPLETION_CARD, "the mark's line", "exempt", ["textFaint"], {
    reason: DECORATION,
  }),
  ...onAnySurface(STATS_SHEET, "text", "text", ["textStrong", "textSubtle", "textDefault"]),
  ...onAnySurface(
    STATS_SHEET,
    "share bars and their legend",
    "exempt",
    ["textDefault", "textFaint"],
    {
      reason: COUNTED,
    }
  ),
  ...onAnySurface(PARTS, "marks", "symbol", ["textSubtle"]),
];
