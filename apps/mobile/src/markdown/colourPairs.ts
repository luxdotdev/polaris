/** The colour pairs markdown draws, measured by theme/contrast.test.ts. */
import { type ColourPair, onAnySurface, pairsOf } from "../theme/pairs.ts";
import { DECORATION } from "../theme/reasons.ts";

const MARKDOWN = "markdown/Markdown.tsx";

export const MARKDOWN_PAIRS: ReadonlyArray<ColourPair> = [
  ...onAnySurface(MARKDOWN, "text", "text", ["textStrong", "textSubtle", "textDefault"]),
  ...onAnySurface(MARKDOWN, "a checked box", "symbol", ["textSubtle"]),
  ...pairsOf(MARKDOWN, "the box's ✓", "text", ["ground"], ["textSubtle"]),
  ...onAnySurface(MARKDOWN, "rules and a link's underline", "exempt", ["hairline", "textFaint"], {
    reason: DECORATION,
  }),
];
