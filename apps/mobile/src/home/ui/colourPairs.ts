/** The colour pairs Home draws (Paper H4, MX-C, MX-I), measured by theme/contrast.test.ts. */
import { type ColourPair, onAnySurface, type Paint, pairsOf } from "../../theme/pairs.ts";
import { BESIDE_WORDS } from "../../theme/reasons.ts";

const ROWS = "home/ui/rows.tsx";

const CARD = "home/ui/NeedsYouCard.tsx";

const APPROVAL = "home/ui/ApprovalActions.tsx";

const HIDDEN_NOTE = "home/ui/HiddenNote.tsx";

const HEADER = "home/ui/Header.tsx";

const BADGE = "home/ui/NeedsYouBadge.tsx";

const SWIPE = "home/ui/SwipeRow.tsx";

const EMPTY = "home/ui/EmptyHome.tsx";

const GLYPHS = "home/ui/glyphs.tsx";

/** A row's well, and pressed. */
const ROW_GROUNDS: ReadonlyArray<Paint> = ["panel", "raised"];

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
  ...onAnySurface(CARD, "card text", "text", ["textStrong", "textSubtle"]),
  ...onAnySurface(APPROVAL, "the ask and its answers", "text", [
    "needsYouText",
    "textDefault",
    "textStrong",
    "textSubtle",
    "failedText",
  ]),
  ...pairsOf(APPROVAL, "the command", "text", ["textDefault", "textSubtle"], ["ground"]),
  ...pairsOf(APPROVAL, "a filled answer", "text", ["panel"], ["textStrong"]),
  ...onAnySurface(APPROVAL, "answers while the Host is away", "exempt", ["textDefault"], {
    opacity: 0.55,
    reason: "disabled controls (WCAG 1.4.3's exception)",
  }),
  ...onAnySurface(HIDDEN_NOTE, "what an approval leaves out", "text", ["needsYouText"]),
  ...onAnySurface(HEADER, "summary", "text", ["needsYouText", "textSubtle"]),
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
  ...onAnySurface(EMPTY, "ghost rows", "exempt", ["well"], {
    reason: "a placeholder drawing with no content",
  }),
  ...onAnySurface(
    GLYPHS,
    "section marks and the needs you star",
    "exempt",
    ["needsYou", "textSubtle"],
    {
      reason: BESIDE_WORDS,
    }
  ),
];
