import { describe, expect, test } from "bun:test";
import {
  KEYBOARD_GAP,
  keyboardOverlap,
  keyboardTopOf,
  revealOffset,
  sheetBottomPadding,
} from "./keyboard.ts";

/** An 852pt iPhone with a 34pt home indicator and a 336pt keyboard. */
const WINDOW = 852;

const KEYBOARD_TOP = WINDOW - 336;

describe("a sheet's room over the keyboard (RV5)", () => {
  test("a sheet down to the window's bottom lifts its footer above the whole keyboard", () => {
    const overlap = keyboardOverlap(WINDOW, KEYBOARD_TOP);
    const footerBottom = WINDOW - sheetBottomPadding(overlap, 34);

    expect(footerBottom).toBeLessThan(KEYBOARD_TOP);
  });

  test("a sheet the system already raised above the keyboard keeps its usual padding", () => {
    expect(sheetBottomPadding(keyboardOverlap(KEYBOARD_TOP - 20, KEYBOARD_TOP), 34)).toBe(34);
  });

  test("with the keyboard hidden the footer clears the home indicator", () => {
    expect(sheetBottomPadding(keyboardOverlap(WINDOW, null), 34)).toBe(34);
    expect(sheetBottomPadding(keyboardOverlap(WINDOW, null), 0)).toBe(16);
  });
});

describe("the keyboard's frame, normalized (F5b)", () => {
  test("an empty frame at y 0 is no keyboard, not one covering the whole sheet", () => {
    const top = keyboardTopOf({ screenY: 0, height: 0 }, WINDOW);

    expect(sheetBottomPadding(keyboardOverlap(WINDOW, top), 34)).toBe(34);
  });

  test("a cross-fade frame (y 0, its real height) covers only the keyboard's height", () => {
    expect(keyboardTopOf({ screenY: 0, height: 336 }, WINDOW)).toBe(KEYBOARD_TOP);
  });

  test("a frame the system placed is read as it is", () => {
    expect(keyboardTopOf({ screenY: KEYBOARD_TOP, height: 336 }, WINDOW)).toBe(KEYBOARD_TOP);
    expect(keyboardTopOf(null, WINDOW)).toBeNull();
  });
});

describe("the focused field revealed in a body the keyboard shrank (F5b)", () => {
  /** The large detent's body above a 336pt keyboard: 346pt of it left. */
  const body = { offset: 0, viewport: 346 };

  test("Send back's field low in a long Claim scrolls up to sit above the keyboard", () => {
    const field = { top: 520, height: 44 };
    const offset = revealOffset(field, body);

    expect(offset).not.toBeNull();
    // The field's bottom and its gap land inside the visible body, not under the keyboard.
    expect(field.top + field.height + KEYBOARD_GAP).toBe((offset ?? 0) + body.viewport);
  });

  test("a field already in view stays where it is: no second inset", () => {
    expect(revealOffset({ top: 120, height: 44 }, body)).toBeNull();
  });

  test("a field scrolled above the body comes back down to its top", () => {
    expect(revealOffset({ top: 40, height: 44 }, { offset: 300, viewport: 346 })).toBe(30);
  });

  test("a field taller than the body shows its first line", () => {
    expect(revealOffset({ top: 600, height: 500 }, body)).toBe(590);
  });
});
