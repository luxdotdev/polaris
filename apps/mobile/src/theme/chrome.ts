/**
 * The Mobile App's own chrome colours, beside `@polaris/ui/tokens`' palette and keyed the same way
 * in every theme: dark's white edges become light's hairline, as the Desktop App's panels do.
 */
export interface MobileChrome {
  /** A floating card's or button's 1px edge (dark: white 12%; light: tokens.css's hairline). */
  readonly edge: string;
  /** A floating card's shadow (light: `--shadow-float`'s 10%). */
  readonly floatShadow: string;
  /** A Constellation's Task rail. */
  readonly rail: string;
  /** The dim behind a sheet (MX-H). */
  readonly sheetScrim: string;
  /** A sheet's top edge and its grabber. */
  readonly sheetEdge: string;
  readonly grabber: string;
}

const dark = {
  edge: "#ffffff1f",
  floatShadow: "#000000a0",
  rail: "#ffffff24",
  sheetEdge: "#ffffff1f",
  grabber: "#ffffff33",
} as const;

export const chrome = {
  light: {
    edge: "#00000012",
    floatShadow: "#0000001a",
    rail: "#0000001f",
    sheetScrim: "#0a0b0c42",
    sheetEdge: "#00000012",
    grabber: "#0000001f",
  },
  midnight: { ...dark, sheetScrim: "#000000a6" },
  moonlit: { ...dark, sheetScrim: "#0b0c0eb3" },
} as const satisfies Record<"light" | "midnight" | "moonlit", MobileChrome>;
