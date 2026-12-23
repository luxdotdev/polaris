/** The colour pairs duo draws, measured by theme/contrast.test.ts. */
import { type ColourPair, onAnySurface, pairsOf } from "../theme/pairs.ts";
import { DECORATION } from "../theme/reasons.ts";

const CONTEXT_GALLERY = "duo/ContextGallery.tsx";

const CONTEXT_GATE = "duo/ContextGate.tsx";

const CONTEXT_PANE = "duo/ContextPane.tsx";

const DUO_SHELL = "duo/DuoShell.tsx";

const MONITOR = "duo/Monitor.tsx";

const MONITOR_SKY = "duo/MonitorSky.tsx";

export const DUO_PAIRS: ReadonlyArray<ColourPair> = [
  ...onAnySurface(CONTEXT_GALLERY, "text", "text", ["textSubtle"]),
  ...onAnySurface(CONTEXT_GATE, "text", "text", ["textSubtle"]),
  ...onAnySurface(CONTEXT_PANE, "text", "text", [
    "severityCriticalText",
    "severityHighText",
    "severityMediumText",
    "severityLowText",
    "textSubtle",
    "textStrong",
    "failedText",
    "textDefault",
    "diffRemovedText",
  ]),
  ...onAnySurface(CONTEXT_PANE, "marks", "symbol", [
    "severityCritical",
    "severityHigh",
    "severityMedium",
    "severityLow",
  ]),
  ...pairsOf(CONTEXT_PANE, "the added count", "text", ["diffAddedText"], ["panel", "well"]),
  ...onAnySurface(CONTEXT_PANE, "a section's star", "exempt", ["starlight"], {
    reason: DECORATION,
  }),
  ...onAnySurface(DUO_SHELL, "text", "text", ["textSubtle"]),
  ...onAnySurface(MONITOR, "text", "text", [
    "textSubtle",
    "textStrong",
    "needsYouText",
    "textDefault",
    "failedText",
  ]),
  ...pairsOf(MONITOR, "a filled action", "text", ["panel"], ["textStrong"]),
  ...onAnySurface(MONITOR_SKY, "text", "text", ["needsYouText", "textDefault", "textSubtle"]),
];
