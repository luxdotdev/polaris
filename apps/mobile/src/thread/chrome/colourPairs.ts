/** The colour pairs thread/chrome draws, measured by theme/contrast.test.ts. */
import { type ColourPair, onAnySurface, type Paint } from "../../theme/pairs.ts";
import { DIVIDER, SURFACE } from "../../theme/reasons.ts";

const GLASS = "thread/chrome/Glass.tsx";

const SCROLL_EDGE = "thread/chrome/ScrollEdge.tsx";

const THREAD_CHROME = "thread/chrome/ThreadChrome.tsx";

const THREAD_HEADER = "thread/chrome/ThreadHeader.tsx";

/** Everything the chrome sets as text, and the transcript text that can scroll under the edge. */
const CHROME_TEXT: ReadonlyArray<Paint> = ["textStrong", "textDefault", "textSubtle"];

/**
 * The chrome's text over the glass edge's tint, with the transcript's sharpest text right under it:
 * measured unblurred, so the glass's blur is only margin.
 */
const OVER_THE_EDGE: ReadonlyArray<ColourPair> = CHROME_TEXT.flatMap((fg) =>
  CHROME_TEXT.map((under) => ({
    file: SCROLL_EDGE,
    where: "chrome text over the edge, transcript text under it",
    kind: "text" as const,
    fg,
    on: "ground@f5" as const,
    under,
    anywhere: true as const,
  }))
);

export const THREAD_CHROME_PAIRS: ReadonlyArray<ColourPair> = [
  ...onAnySurface(GLASS, "text", "text", ["textStrong"]),
  ...onAnySurface(SCROLL_EDGE, "the edge and its tail", "exempt", ["ground", "ground@f5"], {
    reason: SURFACE,
  }),
  ...OVER_THE_EDGE,
  ...onAnySurface(THREAD_CHROME, "text", "text", ["textStrong"]),
  ...onAnySurface(THREAD_CHROME, "the pill's rule", "exempt", ["hairline"], { reason: DIVIDER }),
  ...onAnySurface(THREAD_HEADER, "text", "text", ["textSubtle", "textDefault"]),
];
