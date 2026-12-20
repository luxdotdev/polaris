/** The colour pairs Accept's chip and the Critical confirmation draw, measured by theme/contrast.test.ts. */
import { type ColourPair, onAnySurface, type Paint, pairsOf } from "../../theme/pairs.ts";

const CHIP = "review/accept/AcceptChip.tsx";

const CONFIRMATION = "review/accept/CriticalConfirmation.tsx";

const DEMO = "review/accept/demo.tsx";

/** Where each caller puts the tinted chip: inside Accept, on the hero or a clean well. */
const CHIP_PLACES: ReadonlyArray<readonly [caller: string, under: Paint]> = [
  ["review/ReviewTab/actions.tsx", "raised"],
  ["review/ReviewTab/actions.tsx", "well"],
];

/** Callers whose Accept is filled in text-strong, so they take the `inverted` chip. */
const INVERTED_CALLERS = ["review/ActionBar.tsx", "review/accept/demo.tsx"];

/** Who opens the confirmation; it always sits on the sheet's panel. */
const CONFIRMATION_CALLERS = [
  "review/ReviewTab/actions.tsx",
  "review/ReviewView.tsx",
  "review/accept/demo.tsx",
  "review/gallery/Gallery.tsx",
];

const confirmation = (caller: string): ReadonlyArray<ColourPair> => [
  ...pairsOf(CONFIRMATION, "sheet text", "text", ["textStrong", "textSubtle"], ["panel"], {
    caller,
  }),
  ...pairsOf(
    CONFIRMATION,
    "the sheet's ◆",
    "symbol",
    ["severityCritical"],
    ["severityCriticalFill"],
    {
      under: "panel",
      caller,
    }
  ),
  ...pairsOf(
    CONFIRMATION,
    "a Critical",
    "text",
    ["severityCriticalText", "textStrong", "textSubtle"],
    ["severityCritical@14"],
    { under: "panel", caller }
  ),
];

export const ACCEPT_PAIRS: ReadonlyArray<ColourPair> = [
  ...CHIP_PLACES.flatMap(([caller, under]) => [
    ...pairsOf(
      CHIP,
      "open Criticals count",
      "text",
      ["severityCriticalText"],
      ["severityCriticalFill"],
      {
        under,
        caller,
      }
    ),
    ...pairsOf(CHIP, "the count's ◆", "symbol", ["severityCritical"], ["severityCriticalFill"], {
      under,
      caller,
    }),
  ]),
  ...INVERTED_CALLERS.flatMap((caller) => [
    ...pairsOf(CHIP, "open Criticals count, inverted", "text", ["ground"], ["textStrong"], {
      caller,
    }),
    ...pairsOf(CHIP, "the count's ◆, inverted", "symbol", ["severityCritical"], ["textStrong"], {
      caller,
    }),
  ]),
  ...CONFIRMATION_CALLERS.flatMap(confirmation),
  ...pairsOf(CONFIRMATION, "Ask to fix", "text", ["panel"], ["textStrong"]),
  ...pairsOf(CONFIRMATION, "Accept anyway", "text", ["severityCriticalText"], ["raised"]),
  ...onAnySurface(DEMO, "the demo's note", "text", ["textSubtle"]),
  ...pairsOf(DEMO, "Accept, filled", "text", ["panel"], ["textStrong"]),
  ...onAnySurface(DEMO, "the demo's screen", "exempt", ["ground"], {
    reason: "a development screen's ground",
  }),
];
