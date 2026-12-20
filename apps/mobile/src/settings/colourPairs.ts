/** The colour pairs settings draws, measured by theme/contrast.test.ts. */
import { type ColourPair, onAnySurface, pairsOf } from "../theme/pairs.ts";
import { DECORATION, DIVIDER } from "../theme/reasons.ts";

const POLARIS_ACCOUNTS = "settings/PolarisAccounts.tsx";

const SETTINGS_SCREEN = "settings/SettingsScreen.tsx";

const THEME_CARD = "settings/ThemeCard.tsx";

const THEME_SOURCE_PICKER = "settings/ThemeSourcePicker.tsx";

export const SETTINGS_PAIRS: ReadonlyArray<ColourPair> = [
  ...onAnySurface(POLARIS_ACCOUNTS, "text", "text", ["textDefault", "textStrong", "textSubtle"]),
  ...onAnySurface(SETTINGS_SCREEN, "text", "text", ["textSubtle", "textStrong", "needsYouText"]),
  ...onAnySurface(SETTINGS_SCREEN, "marks", "symbol", ["textDefault"]),
  ...onAnySurface(SETTINGS_SCREEN, "a row's chevron", "exempt", ["textFaint"], {
    reason: DECORATION,
  }),
  ...onAnySurface(SETTINGS_SCREEN, "rows' dividers", "exempt", ["hairline"], { reason: DIVIDER }),
  ...onAnySurface(THEME_CARD, "text", "text", ["textStrong", "textSubtle"]),
  ...pairsOf(THEME_CARD, "the chosen card's ✓", "symbol", ["panel"], ["textStrong"]),
  ...onAnySurface(THEME_SOURCE_PICKER, "text", "text", ["textStrong", "textSubtle"]),
];
