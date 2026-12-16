/** The colour pairs home draws, measured by theme/contrast.test.ts. */
import { type ColourPair, onAnySurface } from "../theme/pairs.ts";
import { DECORATION } from "../theme/reasons.ts";

const HOME_SCREEN = "home/HomeScreen.tsx";

export const HOME_PAIRS: ReadonlyArray<ColourPair> = [
  ...onAnySurface(HOME_SCREEN, "text", "text", ["textDefault", "textSubtle", "needsYouText"]),
  ...onAnySurface(HOME_SCREEN, "the hero's page dots", "exempt", ["textFaint", "needsYou"], {
    opacity: 0.6,
    reason: "the hero's count says the place",
  }),
  ...onAnySurface(HOME_SCREEN, "Next up's chevron", "exempt", ["textFaint"], {
    reason: DECORATION,
  }),
];
