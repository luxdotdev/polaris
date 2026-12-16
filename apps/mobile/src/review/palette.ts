/**
 * The diff's colours in the current theme: DESIGN.md's diff fills over the panel, or the colourblind
 * (`-cvd`) blue and orange pair with its own text colours. Fills are blended to opaque colours
 * up front, so a line needs one background and no overlay.
 */
import { contrast, TEXT_CONTRAST } from "../theme/contrast.ts";
import type { MobileColours } from "../theme/index.ts";

export interface DiffPalette {
  readonly addedText: string;
  readonly removedText: string;
  readonly addedBg: string;
  readonly removedBg: string;
  /** The changed tokens' fill inside a line. */
  readonly addedEmphasis: string;
  readonly removedEmphasis: string;
  /** The changed tokens' text: the line's text, deepened only as far as 4.5:1 on the fill needs. */
  readonly addedEmphasisText: string;
  readonly removedEmphasisText: string;
}

const channels = (hex: string) => [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));

/** `colour` at `alpha` (0–1) over the opaque `ground`, as an opaque `#rrggbb`. */
export const over = (colour: string, alpha: number, ground: string): string => {
  const top = channels(colour);
  const under = channels(ground);

  return `#${top
    .map((c, i) => Math.round(c * alpha + (under[i] ?? 0) * (1 - alpha)))
    .map((c) => c.toString(16).padStart(2, "0"))
    .join("")}`;
};

/** DESIGN.md: line fills at about 10%. */
const FILL = 0.1;

/** DESIGN.md: emphasised tokens at 25%, as the diff-*-emphasis tokens. */
const EMPHASIS = 0.25;

/** `text` moved toward `strong` in 5% steps until it clears 4.5:1 on `fill`. */
export const readableOn = (text: string, fill: string, strong: string): string => {
  for (let step = 0; step <= 20; step += 1) {
    const mixed = over(strong, step / 20, text);

    if (contrast(mixed, fill) >= TEXT_CONTRAST) return mixed;
  }

  return strong;
};

const side = (colours: MobileColours, base: string, text: string) => {
  const emphasis = over(base, EMPHASIS, colours.panel);

  return {
    text,
    bg: over(base, FILL, colours.panel),
    emphasis,
    emphasisText: readableOn(text, emphasis, colours.textStrong),
  };
};

export const diffPalette = (colours: MobileColours, colourblind: boolean): DiffPalette => {
  const added = colourblind
    ? side(colours, colours.diffAddedCvd, colours.diffAddedCvdText)
    : side(colours, colours.diffAdded, colours.diffAddedText);

  const removed = colourblind
    ? side(colours, colours.diffRemovedCvd, colours.diffRemovedCvdText)
    : side(colours, colours.diffRemoved, colours.diffRemovedText);

  return {
    addedText: added.text,
    removedText: removed.text,
    addedBg: added.bg,
    removedBg: removed.bg,
    addedEmphasis: added.emphasis,
    removedEmphasis: removed.emphasis,
    addedEmphasisText: added.emphasisText,
    removedEmphasisText: removed.emphasisText,
  };
};
