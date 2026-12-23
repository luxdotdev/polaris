/** The colour pairs celestials draw, measured by theme/contrast.test.ts. */
import { type ColourPair, onAnySurface } from "../theme/pairs.ts";

export const CELESTIAL_PAIRS: ReadonlyArray<ColourPair> = [
  ...onAnySurface("celestial/Celestial.tsx", "an unhued Harness's body", "symbol", ["textSubtle"]),
];
