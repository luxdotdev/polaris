/** The colour pairs composer draws, measured by theme/contrast.test.ts. */
import { type ColourPair, onAnySurface, pairsOf } from "../theme/pairs.ts";
import { DECORATION, DISABLED } from "../theme/reasons.ts";

const CONTROL_ROW = "composer/ControlRow.tsx";

const MODEL_SHEET = "composer/ModelSheet.tsx";

const PERMISSION_CHIP = "composer/PermissionChip.tsx";

const CONTROLS = "composer/controls.tsx";

export const COMPOSER_PAIRS: ReadonlyArray<ColourPair> = [
  ...onAnySurface(CONTROL_ROW, "text", "text", ["textDefault", "textSubtle"]),
  ...onAnySurface(CONTROL_ROW, "marks", "symbol", ["textDefault"]),
  ...onAnySurface(CONTROL_ROW, "a chip with nothing to pick", "exempt", ["textFaint"], {
    reason: DISABLED,
  }),
  ...onAnySurface(CONTROL_ROW, "a chip's chevron", "exempt", ["textFaint"], { reason: DECORATION }),
  ...onAnySurface(CONTROL_ROW, "the context ring, nearly full", "symbol", ["needsYouText"]),
  ...pairsOf(CONTROL_ROW, "Send's ↑", "symbol", ["bg"], ["starlight"]),
  ...pairsOf(CONTROL_ROW, "Stop's square", "symbol", ["textStrong"], ["fillSelected"]),
  ...onAnySurface(MODEL_SHEET, "text", "text", [
    "textStrong",
    "textSubtle",
    "starlightText",
    "textDefault",
    "failedText",
  ]),
  ...onAnySurface(PERMISSION_CHIP, "text", "text", ["textDefault"]),
  ...onAnySurface(PERMISSION_CHIP, "marks", "symbol", ["textSubtle"]),
  ...onAnySurface(PERMISSION_CHIP, "the chip's chevron", "exempt", ["textFaint"], {
    reason: DECORATION,
  }),
  ...onAnySurface(CONTROLS, "text", "text", ["textDefault", "textSubtle"]),
  ...onAnySurface(CONTROLS, "marks", "symbol", ["textSubtle", "textStrong"]),
];
