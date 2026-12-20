/** The colour pairs link draws, measured by theme/contrast.test.ts. */
import { type ColourPair, onAnySurface, pairsOf } from "../theme/pairs.ts";
import { BESIDE_WORDS, DECORATION } from "../theme/reasons.ts";

const LINK_SCREEN = "link/LinkScreen.tsx";

const SCAN_SHEET = "link/ScanSheet.tsx";

const SKY = "link/Sky.tsx";

const VIEWFINDER = "link/Viewfinder.tsx";

export const LINK_PAIRS: ReadonlyArray<ColourPair> = [
  ...onAnySurface(LINK_SCREEN, "text", "text", ["textStrong", "textSubtle"]),
  ...onAnySurface(SCAN_SHEET, "text", "text", [
    "failedText",
    "textDefault",
    "textSubtle",
    "textStrong",
  ]),
  ...onAnySurface(SCAN_SHEET, "the link's placeholder", "text", ["textSubtle"]),
  ...onAnySurface(SCAN_SHEET, "the linking dither", "exempt", ["starlight"], {
    reason: BESIDE_WORDS,
  }),
  ...pairsOf(SCAN_SHEET, "filled actions", "text", ["panel"], ["textStrong"]),
  ...pairsOf(SCAN_SHEET, "the linked ✓", "symbol", ["panel"], ["textStrong"]),
  ...onAnySurface(SCAN_SHEET, "the failed kicker's dot", "exempt", ["failed"], {
    reason: BESIDE_WORDS,
  }),
  ...onAnySurface(SKY, "text", "text", ["textDefault"]),
  ...onAnySurface(VIEWFINDER, "text", "text", ["textSubtle"]),
  ...onAnySurface(VIEWFINDER, "marks", "symbol", ["textStrong"]),
  ...onAnySurface(VIEWFINDER, "the frame's fade", "exempt", ["raised"], { reason: DECORATION }),
];
