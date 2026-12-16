/** The colour pairs shared draws, measured by theme/contrast.test.ts. */
import { type ColourPair, onAnySurface, pairsOf } from "../theme/pairs.ts";
import { DECORATION } from "../theme/reasons.ts";

const COMMENTS_SHEET = "shared/CommentsSheet.tsx";

const QUEUED_TURNS = "shared/QueuedTurns.tsx";

const ROW_PARTS = "shared/RowParts.tsx";

const SHARE_SHEET = "shared/ShareSheet.tsx";

const SHARED_WITH_YOU = "shared/SharedWithYou.tsx";

const THREAD_PARTS = "shared/ThreadParts.tsx";

export const SHARED_PAIRS: ReadonlyArray<ColourPair> = [
  ...onAnySurface(COMMENTS_SHEET, "text", "text", ["textSubtle", "textDefault", "textStrong"]),
  ...onAnySurface(QUEUED_TURNS, "text", "text", ["textStrong", "textSubtle", "textDefault"]),
  ...onAnySurface(QUEUED_TURNS, "the edit's placeholder", "text", ["textSubtle"]),
  ...onAnySurface(ROW_PARTS, "text", "text", ["textDefault", "textSubtle", "textStrong"]),
  ...onAnySurface(ROW_PARTS, "marks", "symbol", ["textSubtle"]),
  ...onAnySurface(SHARE_SHEET, "text", "text", ["textDefault", "textStrong", "failedText"]),
  ...onAnySurface(SHARE_SHEET, "the note's placeholder", "text", ["textSubtle"]),
  ...pairsOf(SHARE_SHEET, "Share, filled", "text", ["ground"], ["starlightText"]),
  ...onAnySurface(SHARED_WITH_YOU, "text", "text", ["textDefault", "textStrong", "textSubtle"]),
  ...pairsOf(SHARED_WITH_YOU, "Open, filled", "text", ["ground"], ["starlightText"]),
  ...onAnySurface(THREAD_PARTS, "text", "text", [
    "textSubtle",
    "textDefault",
    "textStrong",
    "failedText",
  ]),
  ...onAnySurface(THREAD_PARTS, "marks", "symbol", ["textDefault"]),
  ...onAnySurface(THREAD_PARTS, "the reply's placeholder", "text", ["textSubtle"]),
  ...pairsOf(THREAD_PARTS, "Reply, filled", "text", ["ground"], ["starlightText"]),
  ...onAnySurface(THREAD_PARTS, "a quote's rule", "exempt", ["starlight"], { reason: DECORATION }),
];
