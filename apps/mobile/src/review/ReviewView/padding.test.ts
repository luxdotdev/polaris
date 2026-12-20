import { describe, expect, test } from "bun:test";
import { paneInsets } from "../../duo/posture.ts";
import { screenPadding } from "./padding.ts";

// The cover display in landscape, its bar on the left (the simulator's report).
const window = { width: 678, height: 466 };

const insets = { top: 0, bottom: 34, left: 84, right: 0 };

const housing = { x: 0, y: 0, width: 84, height: 82 };

/** The header's own padding before Back. */
const HEADER_PADDING = 16;

describe("screenPadding", () => {
  test("in left-bar landscape, Back starts clear of the sensor housing", () => {
    const edges = paneInsets({ x: 0, y: 0, ...window }, window, insets, [housing]);
    const back = screenPadding(edges).paddingLeft + HEADER_PADDING;

    expect(back).toBeGreaterThanOrEqual(housing.x + housing.width);
  });

  test("leaves the bottom to the action bar", () => {
    expect(screenPadding(insets)).toEqual({ paddingTop: 0, paddingLeft: 84, paddingRight: 0 });
  });
});
