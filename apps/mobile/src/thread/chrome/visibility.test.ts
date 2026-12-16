import { describe, expect, test } from "bun:test";
import {
  CHROME_AT_LATEST,
  type ChromeScroll,
  chromeScroll,
  chromeArrangement,
} from "./visibility.ts";

const scroll = (offsets: ReadonlyArray<number>, end = Infinity): ChromeScroll =>
  offsets.reduce((was, offset) => chromeScroll(was, offset, end), CHROME_AT_LATEST);

describe("the thread's floating chrome (MR-1a, MR-1b)", () => {
  test("shows at the latest turn", () => {
    expect(scroll([0, 10, 20]).shown).toBe(true);
  });

  test("hides once the transcript scrolls back", () => {
    expect(scroll([0, 40, 120, 300]).shown).toBe(false);
  });

  test("returns on scrolling forward, though still far from the latest turn", () => {
    expect(scroll([0, 400, 800, 780, 760]).shown).toBe(true);
  });

  test("a small bounce back doesn't bring it back", () => {
    expect(scroll([0, 400, 800, 795]).shown).toBe(false);
  });

  test("hides again when scrolling back after it returned", () => {
    expect(scroll([0, 800, 700, 720, 760]).shown).toBe(false);
  });

  test("the bounce past the oldest end doesn't bring it back", () => {
    expect(scroll([0, 400, 900, 960, 900], 900).shown).toBe(false);
  });

  test("a repeated offset neither travels nor turns the run around", () => {
    expect(scroll([0, 100, 80, 85, 93]).shown).toBe(false);
    expect(scroll([0, 100, 80, 85, 85, 93]).shown).toBe(false);
  });

  test("always shows within reach of the latest turn", () => {
    expect(scroll([0, 800, 900, 10]).shown).toBe(true);
  });
});

describe("its arrangement, from the pane the thread fills", () => {
  test("folded landscape is one pill (MR-1c); portrait and a regular iPhone keep the buttons", () => {
    expect(chromeArrangement({ width: 874, height: 402 })).toBe("pill");
    expect(chromeArrangement({ width: 402, height: 874 })).toBe("buttons");
    expect(chromeArrangement({ width: 1180, height: 820 })).toBe("buttons");
  });

  test("an unfolded Duo's side-by-side pane keeps the buttons; a half-folded top half is a pill", () => {
    expect(chromeArrangement({ width: 455.5, height: 669 })).toBe("buttons");
    expect(chromeArrangement({ width: 951, height: 314 })).toBe("pill");
  });

  test("buttons until the pane is measured", () => {
    expect(chromeArrangement(null)).toBe("buttons");
  });
});
