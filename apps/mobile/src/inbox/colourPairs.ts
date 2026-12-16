/** The colour pairs inbox draws, measured by theme/contrast.test.ts. */
import { type ColourPair, onAnySurface } from "../theme/pairs.ts";

const INBOX_SHEET = "inbox/InboxSheet.tsx";

export const INBOX_PAIRS: ReadonlyArray<ColourPair> = [
  ...onAnySurface(INBOX_SHEET, "text", "text", ["textStrong", "textSubtle"]),
  ...onAnySurface(INBOX_SHEET, "a Host's state dot", "symbol", [
    "diffAddedText",
    "needsYouText",
    "failedText",
    "textSubtle",
  ]),
];
