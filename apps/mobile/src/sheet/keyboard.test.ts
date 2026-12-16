import { describe, expect, test } from "bun:test";
import { keyboardOverlap, sheetBottomPadding } from "./keyboard.ts";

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
