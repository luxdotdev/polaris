import { describe, expect, test } from "bun:test";
import { forEveryCombination } from "@polaris/view-state/testing";
import {
  clampOverlay,
  clampWidth,
  defaultOverlayWidth,
  defaultWidth,
  INTENT_MIN,
  isNarrow,
  MIN_WIDTH,
  OutputView,
  outputViewOf,
  overlayCss,
  widthCss,
} from "./layout.ts";

describe("output layout", () => {
  test("the default is 80% of what the old 448px Intent left", () => {
    // A 1512px window less the 264px sidebar: Output used to get 800px.
    expect(defaultWidth(1248)).toBe(640);
  });

  test("the panel keeps its minimum and leaves Intent its own", () => {
    expect(clampWidth(100, 1200)).toBe(MIN_WIDTH);
    expect(clampWidth(5000, 1200)).toBe(872);
  });

  test("a stored width is clamped again in CSS", () => {
    expect(widthCss(null)).toContain("0.8");
    expect(widthCss(500)).toBe(`clamp(${MIN_WIDTH}px, 500px, calc(100% - 328px))`);
  });

  test("two columns stop where Intent, the gap and the narrowest panel no longer fit", () => {
    expect(isNarrow(INTENT_MIN + 8 + MIN_WIDTH)).toBe(false);
    expect(isNarrow(INTENT_MIN + 8 + MIN_WIDTH - 1)).toBe(true);
    // Not laid out yet: no flash of the overlay.
    expect(isNarrow(0)).toBe(false);
  });

  test("the overlay takes 80% of the lane and always leaves some of Intent to click", () => {
    expect(defaultOverlayWidth(620)).toBe(496);
    expect(clampOverlay(5000, 480)).toBe(432);
    expect(clampOverlay(100, 480)).toBe(MIN_WIDTH);
    expect(overlayCss(null)).toBe("clamp(360px, 80%, calc(100% - 48px))");
    expect(overlayCss(500)).toBe("clamp(360px, 500px, calc(100% - 48px))");
  });

  test("a narrow lane never shows a second column", () => {
    forEveryCombination({ shown: [true, false], narrow: [true, false] }, (input) => {
      const [wide, narrow] = input.shown
        ? [OutputView.Column(), OutputView.Overlay()]
        : [OutputView.Rail(), OutputView.Strip()];

      expect(outputViewOf(input)).toEqual(input.narrow ? narrow : wide);
    });
  });
});
