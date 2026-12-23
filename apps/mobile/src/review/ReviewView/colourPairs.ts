/** The colour pairs review/ReviewView draws, measured by theme/contrast.test.ts. */
import { type ColourPair, onAnySurface, onFillAnywhere, pairsOf } from "../../theme/pairs.ts";
import { DECORATION, DISABLED } from "../../theme/reasons.ts";
import { SEVERITY_TEXT } from "../ReviewTab/colourPairs.ts";

const ASK_SHEET = "review/ReviewView/AskSheet.tsx";

const BACK = "review/ReviewView/Back.tsx";

const FILES = "review/ReviewView/Files.tsx";

const HERO = "review/ReviewView/Hero.tsx";

const OTHER_CHANGES = "review/ReviewView/OtherChanges.tsx";

/** The Review's ground, which the quiet line and its list are drawn straight on. */
const ON_REVIEW = { caller: "review/ReviewView.tsx" };

const PAGER = "review/ReviewView/Pager.tsx";

const WALKTHROUGH_SHEET = "review/ReviewView/WalkthroughSheet.tsx";

export const REVIEW_REVIEW_VIEW_PAIRS: ReadonlyArray<ColourPair> = [
  ...onAnySurface(ASK_SHEET, "text", "text", [
    "textStrong",
    "textSubtle",
    "failedText",
    "textDefault",
  ]),
  ...onAnySurface(ASK_SHEET, "marks", "symbol", [
    "severityCritical",
    "severityHigh",
    "severityMedium",
    "severityLow",
    "textDefault",
  ]),
  ...onAnySurface(ASK_SHEET, "the question's placeholder", "text", ["textSubtle"]),
  ...pairsOf(ASK_SHEET, "Send's ↑, ready", "symbol", ["ground"], ["starlight"]),
  ...onAnySurface(ASK_SHEET, "Send's ↑, before there's a question", "exempt", ["textFaint"], {
    reason: DISABLED,
  }),
  ...onAnySurface(BACK, "marks", "symbol", ["textStrong"]),
  ...onAnySurface(FILES, "text", "text", ["textDefault"]),
  ...pairsOf(FILES, "who else changed the file", "text", ["textSubtle"], ["well"]),
  ...onAnySurface(HERO, "text", "text", ["textStrong", "textSubtle", "textDefault"]),
  ...onAnySurface(HERO, "marks", "symbol", ["textSubtle"]),
  ...onAnySurface(HERO, "the chevron", "exempt", ["textFaint"], { reason: DECORATION }),
  ...onFillAnywhere(HERO, "the mark's tile", "exempt", ["textSubtle"], "starlight@1f", {
    reason: "the Polaris mark is a picture; the title names the Review",
  }),
  ...pairsOf(
    OTHER_CHANGES,
    "the line, and who changed each file",
    "text",
    ["textSubtle"],
    ["ground"],
    ON_REVIEW
  ),
  ...pairsOf(OTHER_CHANGES, "a file's path", "text", ["textDefault"], ["ground"], ON_REVIEW),
  ...pairsOf(OTHER_CHANGES, "the chevron", "symbol", ["textSubtle"], ["ground"], ON_REVIEW),
  ...onAnySurface(PAGER, "text", "text", [
    "severityCriticalText",
    "severityHighText",
    "severityMediumText",
    "severityLowText",
    "severityLow",
    "textSubtle",
  ]),
  ...onAnySurface(PAGER, "marks", "symbol", [
    "severityCritical",
    "severityHigh",
    "severityMedium",
    "severityLow",
  ]),
  ...pairsOf(PAGER, "a severity's count", "text", SEVERITY_TEXT, ["well"]),
  ...onFillAnywhere(
    PAGER,
    "open Criticals' cell",
    "text",
    ["severityCriticalText"],
    "severityCriticalFill"
  ),
  ...onFillAnywhere(
    PAGER,
    "open Criticals' ◆",
    "symbol",
    ["severityCritical"],
    "severityCriticalFill"
  ),
  ...onAnySurface(WALKTHROUGH_SHEET, "text", "text", [
    "severityCriticalText",
    "severityHighText",
    "severityMediumText",
    "severityLowText",
    "textSubtle",
    "textStrong",
  ]),
  ...onAnySurface(WALKTHROUGH_SHEET, "marks", "symbol", [
    "severityCritical",
    "severityHigh",
    "severityMedium",
    "severityLow",
  ]),
  ...onFillAnywhere(
    WALKTHROUGH_SHEET,
    "Needs extra care",
    "text",
    ["severityCriticalText"],
    "severityCriticalFill"
  ),
  ...onFillAnywhere(
    WALKTHROUGH_SHEET,
    "its ◆",
    "symbol",
    ["severityCritical"],
    "severityCriticalFill"
  ),
];
