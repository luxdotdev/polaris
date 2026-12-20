/** The colour pairs constellation/ConstellationScreen draws, measured by theme/contrast.test.ts. */
import { type ColourPair, onAnySurface, pairsOf } from "../../theme/pairs.ts";
import { BESIDE_WORDS } from "../../theme/reasons.ts";

const CLAIM_NOTICE = "constellation/ConstellationScreen/ClaimNotice.tsx";

const TASK_SHEET = "constellation/ConstellationScreen/TaskSheet.tsx";

const TASKS_SHEET = "constellation/ConstellationScreen/TasksSheet.tsx";

const INDEX = "constellation/ConstellationScreen/index.tsx";

export const CONSTELLATION_CONSTELLATION_SCREEN_PAIRS: ReadonlyArray<ColourPair> = [
  ...onAnySurface(CLAIM_NOTICE, "text", "text", ["needsYouText"]),
  ...onAnySurface(CLAIM_NOTICE, "the notice's dot", "exempt", ["needsYou"], {
    reason: BESIDE_WORDS,
  }),
  ...pairsOf(CLAIM_NOTICE, "Review, filled", "text", ["ground"], ["textStrong"]),
  ...onAnySurface(TASK_SHEET, "text", "text", ["textStrong", "textSubtle", "textDefault"]),
  ...onAnySurface(TASK_SHEET, "marks", "symbol", ["textSubtle"]),
  ...onAnySurface(
    TASK_SHEET,
    "the status dot",
    "exempt",
    ["textStrong", "needsYou", "failed", "textFaint"],
    {
      reason: BESIDE_WORDS,
    }
  ),
  ...pairsOf(TASK_SHEET, "the primary action, filled", "text", ["panel"], ["textStrong"]),
  ...onAnySurface(TASKS_SHEET, "text", "text", ["textSubtle"]),
  ...onAnySurface(INDEX, "text", "text", ["textSubtle", "textDefault"]),
  ...onAnySurface(INDEX, "the progress line's needs you dot", "symbol", ["needsYouText"]),
];
