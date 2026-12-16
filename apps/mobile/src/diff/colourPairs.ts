/** The colour pairs diff draws, measured by theme/contrast.test.ts. */
import { type ColourPair, onAnySurface, pairsOf } from "../theme/pairs.ts";
import { DECORATION, DIVIDER } from "../theme/reasons.ts";
import { SEVERITY_MARK } from "../review/ReviewTab/colourPairs.ts";

const FILE_DIFF_SCREEN = "diff/FileDiffScreen.tsx";

const FILE_PAGE = "diff/FilePage.tsx";

const FINDING_CARD = "diff/FindingCard.tsx";

const HUNK_VIEW = "diff/HunkView.tsx";

const CHROME = "diff/chrome.tsx";

const LINES = "diff/lines.tsx";

export const DIFF_PAIRS: ReadonlyArray<ColourPair> = [
  ...onAnySurface(FILE_DIFF_SCREEN, "text", "text", ["textStrong", "textSubtle"]),
  ...onAnySurface(FILE_DIFF_SCREEN, "the fade under the header", "exempt", ["ground"], {
    reason: DECORATION,
  }),
  ...onAnySurface(FILE_PAGE, "text", "text", ["textSubtle"]),
  ...onAnySurface(FILE_PAGE, "the split's gutter", "exempt", ["hairline"], { reason: DIVIDER }),
  ...onAnySurface(FILE_PAGE, "a finding's rule", "symbol", SEVERITY_MARK),
  ...onAnySurface(FINDING_CARD, "text", "text", ["textStrong", "textSubtle", "textDefault"]),
  ...onAnySurface(FINDING_CARD, "marks", "symbol", [
    "severityCritical",
    "severityHigh",
    "severityMedium",
    "severityLow",
  ]),
  ...pairsOf(FINDING_CARD, "the primary action, filled", "text", ["panel"], ["textStrong"]),
  ...onAnySurface(HUNK_VIEW, "text", "text", ["textSubtle"]),
  ...onAnySurface(CHROME, "text", "text", ["diffRemovedText", "textDefault", "textSubtle"]),
  ...onAnySurface(CHROME, "marks", "symbol", [
    "textDefault",
    "textSubtle",
    "textStrong",
    "severityCritical",
    "severityHigh",
    "severityMedium",
    "severityLow",
  ]),
  ...pairsOf(CHROME, "the added count", "text", ["diffAddedText"], ["panel"]),
  ...onAnySurface(CHROME, "the file strip's segments and dot", "symbol", ["textStrong"]),
  ...onAnySurface(LINES, "text", "text", ["textDefault", "textSubtle"]),
  ...onAnySurface(LINES, "the split's gutter", "exempt", ["hairline"], { reason: DIVIDER }),
];
