/** The colour pairs newSession draws, measured by theme/contrast.test.ts. */
import { type ColourPair, onAnySurface, pairsOf } from "../theme/pairs.ts";
import { DECORATION } from "../theme/reasons.ts";

const BLOCKER = "newSession/Blocker.tsx";

const FORK_SOURCE = "newSession/ForkSource.tsx";

const HARNESS_CARDS = "newSession/HarnessCards.tsx";

const NEW_SESSION_SCREEN = "newSession/NewSessionScreen.tsx";

const NOT_READY_PANEL = "newSession/NotReadyPanel.tsx";

const WHERE_LINE = "newSession/WhereLine.tsx";

const WORKSPACE_SHEET = "newSession/WorkspaceSheet.tsx";

export const NEW_SESSION_PAIRS: ReadonlyArray<ColourPair> = [
  ...onAnySurface(BLOCKER, "text", "text", ["textDefault", "textSubtle", "textStrong"]),
  ...onAnySurface(FORK_SOURCE, "text", "text", ["textDefault", "textStrong", "textSubtle"]),
  ...onAnySurface(HARNESS_CARDS, "text", "text", ["textDefault", "textStrong", "textSubtle"]),
  ...onAnySurface(HARNESS_CARDS, "marks", "symbol", ["textStrong"]),
  ...onAnySurface(NEW_SESSION_SCREEN, "text", "text", [
    "starlightText",
    "textStrong",
    "textSubtle",
  ]),
  ...onAnySurface(NOT_READY_PANEL, "text", "text", ["textDefault", "textStrong", "textSubtle"]),
  ...onAnySurface(WHERE_LINE, "text", "text", ["textSubtle", "textDefault", "textStrong"]),
  ...onAnySurface(WHERE_LINE, "a link's underline", "exempt", ["textFaint"], {
    reason: DECORATION,
  }),
  ...onAnySurface(WORKSPACE_SHEET, "text", "text", ["textSubtle", "textStrong", "needsYouText"]),
  ...pairsOf(WORKSPACE_SHEET, "the worktree switch, on", "symbol", ["ground"], ["textDefault"]),
  ...pairsOf(
    WORKSPACE_SHEET,
    "the worktree switch, off",
    "symbol",
    ["textSubtle"],
    ["rowSelected"]
  ),
];
