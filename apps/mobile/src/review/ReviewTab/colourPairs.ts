/** The colour pairs the Review tab draws (Paper MX-K), measured by theme/contrast.test.ts. */
import { type ColourPair, onAnySurface, type Paint, pairsOf } from "../../theme/pairs.ts";

/** What `severityText` gives a count or a word. */
export const SEVERITY_TEXT: ReadonlyArray<Paint> = [
  "severityCriticalText",
  "severityHighText",
  "severityMediumText",
  "severityLowText",
];

/** What `SeverityGlyph` fills its shape with: the shape alone names a count's severity. */
export const SEVERITY_MARK: ReadonlyArray<Paint> = [
  "severityCritical",
  "severityHigh",
  "severityMedium",
  "severityLow",
];

/** What `severityFill` tints a cell with. */
export const SEVERITY_FILL: ReadonlyArray<Paint> = [
  "severityCriticalFill",
  "severityHighFill",
  "severityMediumFill",
  "severityLowFill",
];

const HERO = "review/ReviewTab/Hero.tsx";

const WELLS = "review/ReviewTab/Wells.tsx";

const ACTIONS = "review/ReviewTab/actions.tsx";

const HEADER = "review/ReviewTab/Header.tsx";

/** Accept and Ask to fix sit in the hero (raised) and on a clean well. */
const ACTION_PLACES: ReadonlyArray<readonly [caller: string, ground: Paint]> = [
  [HERO, "raised"],
  [WELLS, "well"],
];

export const REVIEW_TAB_PAIRS: ReadonlyArray<ColourPair> = [
  ...pairsOf(HERO, "hero text", "text", ["textStrong", "textSubtle"], ["raised", "wellRaised"]),
  ...pairsOf(
    "review/ReviewTab/HeroMeta.tsx",
    "hero's line and counts",
    "text",
    ["textSubtle", "diffAddedText", "diffRemovedText"],
    ["raised"],
    { caller: HERO }
  ),
  ...pairsOf(HERO, "kicker", "text", SEVERITY_TEXT, ["raised"]),
  ...pairsOf(HERO, "kicker's severity", "symbol", SEVERITY_MARK, ["raised"]),
  ...pairsOf(HERO, "readout count", "text", SEVERITY_TEXT, ["wellRaised"]),
  ...pairsOf(HERO, "readout severity", "symbol", SEVERITY_MARK, ["wellRaised"]),
  ...pairsOf(
    HERO,
    "open Critical cell",
    "text",
    ["severityCriticalText"],
    ["severityCriticalFill"],
    {
      under: "raised",
    }
  ),
  ...pairsOf(HERO, "open Critical cell", "symbol", ["severityCritical"], ["severityCriticalFill"], {
    under: "raised",
  }),
  ...pairsOf(HERO, "Open review", "text", ["ground"], ["textStrong"]),
  ...pairsOf(HERO, "current page dot", "exempt", ["textStrong"], ["raised"], {
    reason: "the kicker's words carry the place",
  }),
  ...pairsOf(HERO, "page dots", "exempt", ["textFaint"], ["raised"], {
    opacity: 0.6,
    reason: "the kicker's words carry the place",
  }),
  ...pairsOf(WELLS, "well text", "text", ["textStrong", "textSubtle", ...SEVERITY_TEXT], ["well"]),
  ...pairsOf(WELLS, "well severity", "symbol", SEVERITY_MARK, ["well"]),
  ...ACTION_PLACES.flatMap(([caller, ground]) => [
    ...pairsOf(
      ACTIONS,
      "Accept, Ask to fix, a notice",
      "text",
      ["textStrong", "textSubtle", "failedText"],
      [ground],
      { caller }
    ),
    ...pairsOf(ACTIONS, "Accept, disabled", "exempt", ["textStrong"], [ground], {
      opacity: 0.55,
      reason: "a disabled control (WCAG 1.4.3's exception)",
      caller,
    }),
  ]),
  ...onAnySurface(HEADER, "summary", "text", ["severityCriticalText", "textSubtle"]),
  ...pairsOf(
    HEADER,
    "workspace chips",
    "text",
    ["textDefault", "textStrong", "textSubtle"],
    ["panel", "raised"]
  ),
];
