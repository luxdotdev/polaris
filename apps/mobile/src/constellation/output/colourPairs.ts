/** The colour pairs constellation/output draws, measured by theme/contrast.test.ts. */
import { type ColourPair, onAnySurface, onFillAnywhere, pairsOf } from "../../theme/pairs.ts";
import { BESIDE_WORDS } from "../../theme/reasons.ts";

const CONSTELLATION_TAB = "constellation/output/ConstellationTab.tsx";

const OUTPUT_PANE = "constellation/output/OutputPane.tsx";

const REVIEW_GATE = "constellation/output/ReviewGate.tsx";

const ASK = "constellation/output/ask.tsx";

const ROWS = "constellation/output/rows.tsx";

export const CONSTELLATION_OUTPUT_PAIRS: ReadonlyArray<ColourPair> = [
  ...onAnySurface(CONSTELLATION_TAB, "text", "text", [
    "textSubtle",
    "textStrong",
    "textDefault",
    "needsYouText",
  ]),
  ...onAnySurface(
    CONSTELLATION_TAB,
    "the strip's segments",
    "exempt",
    ["accepted", "failed", "needsYou", "textDefault", "textSubtle", "fillSelected"],
    { reason: "the rows under it carry every Task and its state" }
  ),
  // The tab sits on the output pane's second half, which is panel (duo/DuoShell.tsx).
  ...pairsOf(CONSTELLATION_TAB, "the needs you chip", "text", ["needsYouText"], ["needsYouFill"], {
    under: "panel",
    caller: "constellation/output/OutputPane.tsx",
  }),
  ...onFillAnywhere(CONSTELLATION_TAB, "the chip's dot", "exempt", ["needsYou"], "needsYouFill", {
    reason: BESIDE_WORDS,
  }),
  ...onAnySurface(OUTPUT_PANE, "text", "text", ["textSubtle", "textStrong"]),
  ...onAnySurface(REVIEW_GATE, "text", "text", ["textSubtle", "textDefault"]),
  ...onAnySurface(ASK, "text", "text", [
    "failedText",
    "needsYouText",
    "textDefault",
    "textStrong",
    "textSubtle",
  ]),
  ...onAnySurface(ASK, "the answer's placeholder", "text", ["textSubtle"]),
  ...(["panel", "raised"] as const).flatMap((under) =>
    pairsOf(ASK, "Answer, on a row or a selected row", "text", ["needsYouText"], ["needsYouFill"], {
      under,
      caller: "constellation/output/rows.tsx",
    })
  ),
  ...onAnySurface(ROWS, "text", "text", [
    "failedText",
    "textSubtle",
    "needsYouText",
    "textDefault",
    "textStrong",
  ]),
  ...onAnySurface(ROWS, "a done task's id, a met condition", "text", ["acceptedText"]),
];
