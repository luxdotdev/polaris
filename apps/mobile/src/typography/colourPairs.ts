/** The colour pairs typography draws, measured by theme/contrast.test.ts. */
import { type ColourPair, onAnySurface } from "../theme/pairs.ts";

const SECTION_HEADER = "typography/SectionHeader.tsx";

const DATA_LABEL = "typography/DataLabel.tsx";

export const TYPOGRAPHY_PAIRS: ReadonlyArray<ColourPair> = [
  ...onAnySurface(SECTION_HEADER, "text", "text", ["textSubtle"]),
  ...onAnySurface(DATA_LABEL, "text", "text", ["textSubtle"]),
];
