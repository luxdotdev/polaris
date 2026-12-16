/** The colour pairs navigation draws, measured by theme/contrast.test.ts. */
import { type ColourPair, onAnySurface } from "../theme/pairs.ts";

const BACK_BAR = "navigation/BackBar.tsx";

export const NAVIGATION_PAIRS: ReadonlyArray<ColourPair> = [
  ...onAnySurface(BACK_BAR, "text", "text", ["textSubtle"]),
  ...onAnySurface(BACK_BAR, "the back chevron's arms", "symbol", ["textDefault"]),
];
