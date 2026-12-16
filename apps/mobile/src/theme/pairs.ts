/**
 * The colour-pair registry (ENG-1667): each foreground the app draws on each surface, declared next
 * to the components that draw it (`colourPairs.ts`), and measured in every theme by contrast.test.ts.
 */
import { composite, contrast, LARGE_CONTRAST, TEXT_CONTRAST } from "./contrast.ts";
import type { MobileColours } from "./appearance.ts";

export type ColourKey = keyof MobileColours;

/** A token, or a token with a two-digit hex alpha appended (`severityCritical@14`). */
export type Paint = ColourKey | `${ColourKey}@${string}`;

/**
 * `text` needs 4.5:1, `large-text` and `symbol` (a shape that carries meaning, WCAG 1.4.11) 3:1;
 * `exempt` is decoration or a disabled control and says why.
 */
export type PairKind = "text" | "large-text" | "symbol" | "exempt";

export interface ColourPair {
  /** The component's file, relative to `src`. */
  readonly file: string;
  readonly where: string;
  readonly kind: PairKind;
  readonly fg: Paint;
  /** The surface right behind it. */
  readonly on: Paint;
  /** The opaque surface showing through a translucent `on`. */
  readonly under?: Paint;
  /** The opacity of a view between the foreground and `on`, such as a stale mark's. */
  readonly opacity?: number;
  /** Why an exempt pair needs no minimum. */
  readonly reason?: string;
}

export const MINIMUM: Readonly<Record<PairKind, number>> = {
  text: TEXT_CONTRAST,
  "large-text": LARGE_CONTRAST,
  symbol: LARGE_CONTRAST,
  exempt: 1,
};

export const paint = (colours: MobileColours, spec: Paint): string => {
  const [key, alpha = ""] = spec.split("@");

  // SAFETY: a Paint's part before "@" is a ColourKey by its type.
  return `${colours[key as ColourKey]}${alpha}`;
};

const isOpaque = (hex: string) => hex.length === 7;

/** The pair's ratio as the compositor draws it; null when a translucent `on` names nothing under it. */
export const measure = (colours: MobileColours, pair: ColourPair): number | null => {
  const on = paint(colours, pair.on);
  const under = pair.under === undefined ? null : paint(colours, pair.under);

  if (!isOpaque(on) && (under === null || !isOpaque(under))) return null;

  const ground = under === null ? on : composite(on, under);

  return contrast(composite(paint(colours, pair.fg), ground, pair.opacity ?? 1), ground);
};

/** Every combination of `fgs` on `ons`, as one kind of pair in one file. */
export const pairsOf = (
  file: string,
  where: string,
  kind: PairKind,
  fgs: ReadonlyArray<Paint>,
  ons: ReadonlyArray<Paint>,
  extra: Partial<Pick<ColourPair, "under" | "opacity" | "reason">> = {}
): ReadonlyArray<ColourPair> =>
  fgs.flatMap((fg) => ons.map((on) => ({ file, where, kind, fg, on, ...extra })));
