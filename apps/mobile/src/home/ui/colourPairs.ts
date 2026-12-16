/** The colour pairs Home draws (Paper H4, MX-C, MX-I), measured by theme/contrast.test.ts. */
import { type ColourPair, type Paint, pairsOf } from "../../theme/pairs.ts";

const ROWS = "home/ui/rows.tsx";

const CARD = "home/ui/NeedsYouCard.tsx";

const APPROVAL = "home/ui/ApprovalActions.tsx";

const HEADER = "home/ui/Header.tsx";

const BADGE = "home/ui/NeedsYouBadge.tsx";

const SWIPE = "home/ui/SwipeRow.tsx";

const EMPTY = "home/ui/EmptyHome.tsx";

const GLYPHS = "home/ui/glyphs.tsx";

/** A row's well, and pressed. */
const ROW_GROUNDS: ReadonlyArray<Paint> = ["panel", "raised"];

/** The needs you card: Home's raised hero, and the inbox sheet's panel. */
const CARD_GROUNDS: ReadonlyArray<Paint> = ["raised", "panel"];

const BESIDE_WORDS = "it sits beside the words it marks";

export const HOME_PAIRS: ReadonlyArray<ColourPair> = [
  ...pairsOf(
    ROWS,
    "row text",
    "text",
    ["textStrong", "textDefault", "textSubtle", "needsYouText", "failedText"],
    ROW_GROUNDS
  ),
  ...pairsOf(ROWS, "task bar, done", "symbol", ["acceptedText"], ["panel"]),
  ...pairsOf(ROWS, "task bar, to do", "exempt", ["fillSelected"], ["panel"], {
    reason: "the track; the progress line says the counts",
  }),
  ...pairsOf(CARD, "card text", "text", ["textStrong", "textSubtle"], CARD_GROUNDS),
  ...pairsOf(
    APPROVAL,
    "the ask and its answers",
    "text",
    ["needsYouText", "textDefault", "textStrong", "textSubtle", "failedText"],
    CARD_GROUNDS
  ),
  ...pairsOf(APPROVAL, "the command", "text", ["textDefault"], ["ground"]),
  ...pairsOf(APPROVAL, "a filled answer", "text", ["panel"], ["textStrong"]),
  ...pairsOf(APPROVAL, "answers while the Host is away", "exempt", ["textDefault"], CARD_GROUNDS, {
    opacity: 0.55,
    reason: "disabled controls (WCAG 1.4.3's exception)",
  }),
  ...pairsOf(HEADER, "summary", "text", ["needsYouText", "textSubtle"], ["ground"]),
  ...pairsOf(
    HEADER,
    "hosts pill and workspace chips",
    "text",
    ["textDefault", "textStrong", "textSubtle"],
    ["panel", "raised"]
  ),
  ...pairsOf(HEADER, "hosts pill's dot and chevron", "exempt", ["textFaint"], ["panel"], {
    reason: "decoration on a labelled button",
  }),
  ...pairsOf(BADGE, "needs you count", "text", ["needsYouText"], ["panel", "raised"]),
  ...pairsOf(SWIPE, "swipe action", "text", ["textStrong"], ["raised"]),
  ...pairsOf(EMPTY, "empty Home", "text", ["textStrong", "textSubtle"], ["well"]),
  ...pairsOf(EMPTY, "its action", "text", ["textDefault"], ["raised"]),
  ...pairsOf(EMPTY, "ghost rows", "exempt", ["well"], ["ground"], {
    reason: "a placeholder drawing with no content",
  }),
  ...pairsOf(
    GLYPHS,
    "section marks and the needs you star",
    "exempt",
    ["needsYou", "textSubtle"],
    ["ground", "raised", "panel"],
    {
      reason: BESIDE_WORDS,
    }
  ),
];
