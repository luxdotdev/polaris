/** The colour pairs review/FindingCard draws, measured by theme/contrast.test.ts. */
import { type ColourPair, onAnySurface, pairsOf } from "../../theme/pairs.ts";

const WELL = "review/FindingCard/Well.tsx";

export const REVIEW_FINDING_CARD_PAIRS: ReadonlyArray<ColourPair> = [
  ...onAnySurface(WELL, "text", "text", ["textStrong", "textSubtle", "textDefault"]),
  ...onAnySurface(WELL, "marks", "symbol", [
    "textSubtle",
    "severityCritical",
    "severityHigh",
    "severityMedium",
    "severityLow",
  ]),
  ...pairsOf(WELL, "the primary action, filled", "text", ["ground"], ["textStrong"]),
];
