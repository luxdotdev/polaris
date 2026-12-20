/** The colour pairs states draws, measured by theme/contrast.test.ts. */
import { type ColourPair, onAnySurface, pairsOf } from "../theme/pairs.ts";
import { BESIDE_WORDS, DECORATION } from "../theme/reasons.ts";

const GALLERY = "states/Gallery.tsx";

const STATE_PANEL = "states/StatePanel.tsx";

const THREAD = "states/thread.tsx";

export const STATES_PAIRS: ReadonlyArray<ColourPair> = [
  ...onAnySurface(GALLERY, "text", "text", ["textStrong"]),
  ...onAnySurface(STATE_PANEL, "text", "text", ["textStrong", "textSubtle", "failedText"]),
  ...pairsOf(STATE_PANEL, "the primary action, filled", "text", ["panel"], ["textStrong"]),
  ...onAnySurface(STATE_PANEL, "the fade into the ground", "exempt", ["ground"], {
    reason: DECORATION,
  }),
  ...onAnySurface(THREAD, "text", "text", [
    "textSubtle",
    "textDefault",
    "textStrong",
    "failedText",
  ]),
  ...onAnySurface(THREAD, "marks", "symbol", ["failed"]),
  ...onAnySurface(THREAD, "a failed bubble's outline", "exempt", ["failed@66"], {
    reason: BESIDE_WORDS,
  }),
];
