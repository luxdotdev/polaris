/** The colour pairs attachments draws, measured by theme/contrast.test.ts. */
import { type ColourPair, onAnySurface } from "../theme/pairs.ts";

const THUMBNAILS = "attachments/Thumbnails.tsx";

export const ATTACHMENTS_PAIRS: ReadonlyArray<ColourPair> = [
  ...onAnySurface(THUMBNAILS, "text", "text", ["textSubtle"]),
];
