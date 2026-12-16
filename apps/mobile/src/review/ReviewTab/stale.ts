/**
 * A Review row whose Host is offline (ENG-1667): its marks dim, its text keeps its token at full
 * opacity, and its meta line says the Host is offline (queue.ts).
 */
export const STALE = {
  /** The Celestial only: Severity shapes name their counts and stay whole (WCAG 1.4.11). */
  markOpacity: 0.55,
  /** Every Text in the row: anything under 1 drops text-subtle below 4.5:1. */
  textOpacity: 1,
} as const;

/** The style a stale row's marks take; its text takes none. */
export const staleMark = (stale: boolean) => (stale ? { opacity: STALE.markOpacity } : null);
