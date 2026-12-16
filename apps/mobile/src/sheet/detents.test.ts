import { describe, expect, test } from "bun:test";
import { detentFractions, detentHeights } from "./detents.ts";

// An iPhone 16 Pro's window: 852pt tall with a 59pt status bar.
const room = { height: 852, topInset: 59 };

describe("detentHeights", () => {
  test("medium is MX-H's 540pt and large stops 10pt under the status bar", () => {
    expect(detentHeights(["medium", "large"], room)).toEqual([540, 783]);
  });

  test("orders the detents, folds duplicates and caps heights at large", () => {
    expect(detentHeights([2000, "large", 300, 300, "medium"], room)).toEqual([300, 540, 783]);
  });

  test("drops detents with no height", () => {
    expect(detentHeights([0, -20, "medium"], room)).toEqual([540]);
  });
});

describe("detentFractions, as the native form sheet takes them", () => {
  test("medium rests at 540pt of the 783pt large detent, which is the whole", () => {
    const [medium, large] = detentFractions(["large", "medium"], room);

    expect(Math.round((medium ?? 0) * 783)).toBe(540);
    expect(large).toBe(1);
  });

  test("a measured height past large folds into large, so the sheet never asks for more", () => {
    expect(detentFractions([900, "large"], room)).toEqual([1]);
  });

  test("a window not measured yet, or nothing to rest at, still presents at large", () => {
    expect(detentFractions(["medium"], { height: 0, topInset: 0 })).toEqual([1]);
    expect(detentFractions([0], room)).toEqual([1]);
  });
});
