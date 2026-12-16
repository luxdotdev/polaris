/** A sheet's room over the software keyboard. Pure, so it is tested. */

/** The gap between the sheet's pinned footer and the keyboard's top edge. */
export const KEYBOARD_GAP = 10;

/** How far the keyboard covers the sheet: both edges in window points; a hidden keyboard is null. */
export const keyboardOverlap = (sheetBottom: number, keyboardTop: number | null): number =>
  keyboardTop === null ? 0 : Math.max(0, Math.round(sheetBottom - keyboardTop));

/** The sheet's bottom padding: clear of the home indicator, or above a keyboard that covers it. */
export const sheetBottomPadding = (overlap: number, safeBottom: number): number =>
  overlap > 0 ? overlap + KEYBOARD_GAP : Math.max(safeBottom, 16);
