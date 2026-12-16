/** The colour pairs review draws, measured by theme/contrast.test.ts. */
import { type ColourPair, onAnySurface, onFillAnywhere, pairsOf } from "../theme/pairs.ts";
import { BESIDE_WORDS, DISABLED } from "../theme/reasons.ts";
import { SEVERITY_FILL, SEVERITY_MARK, SEVERITY_TEXT } from "./ReviewTab/colourPairs.ts";

const ACTION_BAR = "review/ActionBar.tsx";

const DIFF_LIST = "review/DiffList.tsx";

const FINDING_CARD = "review/FindingCard.tsx";

const REVIEW_VIEW = "review/ReviewView.tsx";

const SEVERITY = "review/severity.tsx";

export const REVIEW_PAIRS: ReadonlyArray<ColourPair> = [
  ...onAnySurface(ACTION_BAR, "text", "text", [
    "failedText",
    "textSubtle",
    "textStrong",
    "textDefault",
  ]),
  ...onAnySurface(ACTION_BAR, "the ask's placeholder", "text", ["textSubtle"]),
  ...onAnySurface(ACTION_BAR, "Send, before there's a question", "exempt", ["textFaint"], {
    reason: DISABLED,
  }),
  ...pairsOf(ACTION_BAR, "Accept and Send, filled", "text", ["ground"], ["textStrong"]),
  ...onAnySurface(DIFF_LIST, "text", "text", ["textSubtle", "textDefault"]),
  ...onAnySurface(DIFF_LIST, "marks", "symbol", [
    "severityCritical",
    "severityHigh",
    "severityMedium",
    "severityLow",
  ]),
  ...onAnySurface(FINDING_CARD, "text", "text", [
    "severityCriticalText",
    "severityHighText",
    "severityMediumText",
    "severityLowText",
    "textStrong",
    "textSubtle",
    "textDefault",
  ]),
  ...onAnySurface(FINDING_CARD, "marks", "symbol", [
    "severityCritical",
    "severityHigh",
    "severityMedium",
    "severityLow",
  ]),
  ...pairsOf(FINDING_CARD, "the primary action, filled", "text", ["ground"], ["textStrong"]),
  ...onAnySurface(REVIEW_VIEW, "text", "text", ["textStrong", "textSubtle"]),
  ...onAnySurface(SEVERITY, "text", "text", [
    "severityCriticalText",
    "severityHighText",
    "severityMediumText",
    "severityLowText",
    "textSubtle",
  ]),
  ...onAnySurface(SEVERITY, "marks", "symbol", [
    "severityCritical",
    "severityHigh",
    "severityMedium",
    "severityLow",
  ]),
  ...SEVERITY_FILL.flatMap((fill, i) => [
    ...onFillAnywhere(SEVERITY, "a badge or tally cell", "text", [SEVERITY_TEXT[i] ?? fill], fill),
    ...onFillAnywhere(SEVERITY, "its glyph", "symbol", [SEVERITY_MARK[i] ?? fill], fill),
  ]),
  ...onAnySurface(SEVERITY, "a tally's zero glyph", "exempt", ["textFaint"], {
    reason: BESIDE_WORDS,
  }),
];
