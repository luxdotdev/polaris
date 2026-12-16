/** A sheet's room over the software keyboard. Pure, so it is tested. */

/** The gap between the sheet's pinned footer and the keyboard's top edge. */
export const KEYBOARD_GAP = 10;

/** How far the keyboard covers the sheet: both edges in window points; a hidden keyboard is null. */
export const keyboardOverlap = (sheetBottom: number, keyboardTop: number | null): number =>
  keyboardTop === null ? 0 : Math.max(0, Math.round(sheetBottom - keyboardTop));

/** The sheet's bottom padding: clear of the home indicator, or above a keyboard that covers it. */
export const sheetBottomPadding = (overlap: number, safeBottom: number): number =>
  overlap > 0 ? overlap + KEYBOARD_GAP : Math.max(safeBottom, 16);

/** A keyboard frame as React Native reports it, in window points. */
export interface KeyboardFrame {
  readonly screenY: number;
  readonly height: number;
}

/**
 * The keyboard's top edge, or null for no keyboard. An empty frame is none; a cross-fade frame
 * reports y 0 with its height, so its top is read off the screen's bottom (F5b).
 */
export const keyboardTopOf = (
  frame: KeyboardFrame | null | undefined,
  screenHeight: number
): number | null => {
  if (frame == null || frame.height <= 0) return null;

  return frame.screenY > 0 ? frame.screenY : Math.max(0, screenHeight - frame.height);
};

/** Where the sheet's body scrolls to show its focused field, or null when it shows already. */
export const revealOffset = (
  field: { readonly top: number; readonly height: number },
  body: { readonly offset: number; readonly viewport: number },
  margin = KEYBOARD_GAP
): number | null => {
  if (body.viewport <= 0) return null;
  const above = field.top - margin;
  const below = field.top + field.height + margin;

  if (above < body.offset) return Math.max(0, above);

  if (below <= body.offset + body.viewport) return null;

  // A field taller than the body shows its top, where its first line is.
  return below - above > body.viewport ? above : below - body.viewport;
};
