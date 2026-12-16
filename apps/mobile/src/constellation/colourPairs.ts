/** The colour pairs constellation draws, measured by theme/contrast.test.ts. */
import { type ColourPair, onAnySurface, pairsOf } from "../theme/pairs.ts";
import { BESIDE_WORDS, COUNTED, DECORATION, DISABLED } from "../theme/reasons.ts";

const CLAIM = "constellation/claim.tsx";

const COMPOSER = "constellation/composer.tsx";

const GLYPHS = "constellation/glyphs.tsx";

const ROWS = "constellation/rows.tsx";

export const CONSTELLATION_PAIRS: ReadonlyArray<ColourPair> = [
  ...onAnySurface(CLAIM, "text", "text", [
    "acceptedText",
    "failedText",
    "textDefault",
    "needsYouText",
    "textSubtle",
    "textStrong",
  ]),
  ...onAnySurface(CLAIM, "marks", "symbol", ["diffAddedText", "failedText"]),
  ...onAnySurface(CLAIM, "the answer's placeholder", "text", ["textSubtle"]),
  ...onAnySurface(CLAIM, "Send, before there's an answer", "exempt", ["textFaint"], {
    reason: DISABLED,
  }),
  ...pairsOf(CLAIM, "Accept and Send, filled", "text", ["ground"], ["textStrong"]),
  ...onAnySurface(CLAIM, "the kicker's handed dot", "symbol", ["needsYouText", "textSubtle"]),
  ...onAnySurface(COMPOSER, "text", "text", ["failedText", "textSubtle", "textStrong"]),
  ...onAnySurface(COMPOSER, "the placeholder", "text", ["textSubtle"]),
  ...onAnySurface(COMPOSER, "↑ before there's a message", "exempt", ["textFaint"], {
    reason: DISABLED,
  }),
  ...pairsOf(COMPOSER, "↑, ready", "text", ["ground"], ["textStrong"]),
  ...onAnySurface(GLYPHS, "text", "text", ["textSubtle"]),
  ...onAnySurface(GLYPHS, "marks", "symbol", ["accepted", "textSubtle", "textDefault", "failed"]),
  ...onAnySurface(
    GLYPHS,
    "rail glyphs and gate dots",
    "exempt",
    ["needsYou", "textFaint", "accepted"],
    {
      reason: BESIDE_WORDS,
    }
  ),
  ...onAnySurface(GLYPHS, "the gate's arrow", "exempt", ["textFaint"], { reason: DECORATION }),
  ...onAnySurface(GLYPHS, "the strip's waiting segments", "exempt", ["fillSelected"], {
    reason: COUNTED,
  }),
  ...onAnySurface(ROWS, "text", "text", [
    "textSubtle",
    "needsYouText",
    "acceptedText",
    "failedText",
    "textDefault",
    "textStrong",
  ]),
  ...onAnySurface(ROWS, "the rail line", "exempt", ["rail"], { reason: DECORATION }),
];
