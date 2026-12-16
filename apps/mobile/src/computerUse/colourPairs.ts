/** The colour pairs computerUse draws, measured by theme/contrast.test.ts. */
import { type ColourPair, onAnySurface, pairsOf } from "../theme/pairs.ts";

const COMPUTER_USE_APPROVAL = "computerUse/ComputerUseApproval.tsx";

export const COMPUTER_USE_PAIRS: ReadonlyArray<ColourPair> = [
  ...onAnySurface(COMPUTER_USE_APPROVAL, "text", "text", [
    "textDefault",
    "textSubtle",
    "needsYouText",
  ]),
  ...pairsOf(COMPUTER_USE_APPROVAL, "a filled answer", "text", ["bg"], ["textStrong"]),
];
