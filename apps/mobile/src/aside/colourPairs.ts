/** The colour pairs aside draws, measured by theme/contrast.test.ts. */
import { type ColourPair, onAnySurface } from "../theme/pairs.ts";

const ASIDE_SHEET = "aside/AsideSheet.tsx";

const EXCHANGE = "aside/Exchange.tsx";

const USE_THREAD_ASIDE = "aside/useThreadAside.tsx";

export const ASIDE_PAIRS: ReadonlyArray<ColourPair> = [
  ...onAnySurface(ASIDE_SHEET, "text", "text", ["textSubtle", "failedText", "textDefault"]),
  ...onAnySurface(ASIDE_SHEET, "the question's placeholder", "text", ["textSubtle"]),
  ...onAnySurface(EXCHANGE, "text", "text", [
    "textStrong",
    "textSubtle",
    "failedText",
    "textDefault",
  ]),
  ...onAnySurface(EXCHANGE, "the reading dot", "symbol", ["textSubtle"]),
  ...onAnySurface(USE_THREAD_ASIDE, "text", "text", ["textDefault"]),
];
