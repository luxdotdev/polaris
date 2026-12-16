/** The colour pairs menus draws, measured by theme/contrast.test.ts. */
import { type ColourPair, onAnySurface } from "../theme/pairs.ts";
import { DECORATION } from "../theme/reasons.ts";

const LONG_PRESS_MENU = "menus/LongPressMenu.tsx";

export const MENUS_PAIRS: ReadonlyArray<ColourPair> = [
  ...onAnySurface(LONG_PRESS_MENU, "the lifted preview's ground", "exempt", ["raised", "ground"], {
    reason: DECORATION,
  }),
];
