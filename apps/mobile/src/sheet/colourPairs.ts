/** The colour pairs sheet draws, measured by theme/contrast.test.ts. */
import { type ColourPair, onAnySurface } from "../theme/pairs.ts";
import { BESIDE_WORDS } from "../theme/reasons.ts";

const SHEET_SCREEN = "sheet/SheetScreen.tsx";

const DEMO = "sheet/demo.tsx";

const PARTS = "sheet/parts.tsx";

export const SHEET_PAIRS: ReadonlyArray<ColourPair> = [
  ...onAnySurface(SHEET_SCREEN, "the sheet's surface", "exempt", ["panel"], {
    reason: "a sheet's surface; what's drawn on it is measured where it's drawn",
  }),
  ...onAnySurface(DEMO, "text", "text", [
    "textStrong",
    "textSubtle",
    "needsYouText",
    "textDefault",
  ]),
  ...onAnySurface(DEMO, "the field's placeholder", "text", ["textSubtle"]),
  ...onAnySurface(DEMO, "the kicker's star", "exempt", ["needsYou"], { reason: BESIDE_WORDS }),
  ...onAnySurface(DEMO, "a status footer's dots", "symbol", ["diffAddedText", "needsYouText"]),
  ...onAnySurface(PARTS, "text", "text", ["textStrong", "textSubtle"]),
  ...onAnySurface(PARTS, "marks", "symbol", ["textSubtle"]),
];
