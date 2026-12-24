/** Names and hues the thread shows for a session: its Harness, Model and working time. */
import { harnessEntry, type HarnessKind } from "@polaris/protocol";
import { harnessColour, harnessTextColour } from "../celestial/tones.ts";
import type { MobileColours } from "../theme/index.ts";

/** The Harness's product name ("Claude Code"), or its kind when this build doesn't list it. */
export const harnessName = (kind: HarnessKind): string => harnessEntry(kind)?.name ?? kind;

/** A hued Harness's colour; the others read in plain text (DESIGN.md, Harness hue). */
export const harnessHue = (colours: MobileColours, kind: HarnessKind): string =>
  harnessColour(colours, kind, colours.textDefault);

/** The Harness's hue for words ("Claude Code is working"): its text variant, which clears 4.5:1. */
export const harnessWordHue = (colours: MobileColours, kind: HarnessKind): string =>
  harnessTextColour(colours, kind, colours.textDefault);

/** "1m 12s", "45s", "1h 3m": how long the Turn in flight has worked. */
export const elapsed = (ms: number): string => {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);

  if (hours > 0) return `${hours}h ${minutes % 60}m`;

  return minutes > 0 ? `${minutes}m ${seconds % 60}s` : `${seconds}s`;
};

/** "Claude Code · Vega Studio · polaris", leaving out what isn't known yet. */
export const subtitle = (parts: ReadonlyArray<string | null>): string =>
  parts.filter((part): part is string => part !== null && part !== "").join(" · ");
