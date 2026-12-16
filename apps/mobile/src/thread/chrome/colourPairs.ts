/** The colour pairs thread/chrome draws, measured by theme/contrast.test.ts. */
import { type ColourPair, onAnySurface } from "../../theme/pairs.ts";
import { DECORATION, DIVIDER } from "../../theme/reasons.ts";

const GLASS = "thread/chrome/Glass.tsx";

const THREAD_CHROME = "thread/chrome/ThreadChrome.tsx";

const THREAD_HEADER = "thread/chrome/ThreadHeader.tsx";

export const THREAD_CHROME_PAIRS: ReadonlyArray<ColourPair> = [
  ...onAnySurface(GLASS, "text", "text", ["textStrong"]),
  ...onAnySurface(THREAD_CHROME, "text", "text", ["textStrong"]),
  ...onAnySurface(THREAD_CHROME, "the pill's rule", "exempt", ["hairline"], { reason: DIVIDER }),
  ...onAnySurface(THREAD_CHROME, "the fade under the chrome", "exempt", ["ground"], {
    reason: DECORATION,
  }),
  ...onAnySurface(THREAD_HEADER, "text", "text", ["textSubtle", "textDefault"]),
];
