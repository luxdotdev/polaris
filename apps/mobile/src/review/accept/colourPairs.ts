/** The colour pairs Accept's chip and the Critical confirmation draw, measured by theme/contrast.test.ts. */
import { type ColourPair, pairsOf } from "../../theme/pairs.ts";

const CHIP = "review/accept/AcceptChip.tsx";

const CONFIRMATION = "review/accept/CriticalConfirmation.tsx";

export const ACCEPT_PAIRS: ReadonlyArray<ColourPair> = [
  // The chip sits inside Accept, in the hero (raised) and on a clean well.
  ...(["raised", "well"] as const).flatMap((under) => [
    ...pairsOf(
      CHIP,
      "open Criticals count",
      "text",
      ["severityCriticalText"],
      ["severityCriticalFill"],
      {
        under,
      }
    ),
    ...pairsOf(CHIP, "the count's ◆", "symbol", ["severityCritical"], ["severityCriticalFill"], {
      under,
    }),
  ]),
  ...pairsOf(CONFIRMATION, "sheet text", "text", ["textStrong", "textSubtle"], ["panel"]),
  ...pairsOf(
    CONFIRMATION,
    "the sheet's ◆",
    "symbol",
    ["severityCritical"],
    ["severityCriticalFill"],
    {
      under: "panel",
    }
  ),
  ...pairsOf(
    CONFIRMATION,
    "a Critical",
    "text",
    ["severityCriticalText", "textStrong", "textSubtle"],
    ["severityCritical@14"],
    { under: "panel" }
  ),
  ...pairsOf(CONFIRMATION, "Ask to fix", "text", ["panel"], ["textStrong"]),
  ...pairsOf(CONFIRMATION, "Accept anyway", "text", ["severityCriticalText"], ["raised"]),
];
