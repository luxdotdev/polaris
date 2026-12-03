import { expect, test } from "bun:test";
import { fitScale, panLimit, zoomScale } from "./geometry.ts";

test("fit preserves aspect ratio, fits both axes and does not upscale", () => {
  expect(fitScale({ width: 1200, height: 800 }, { width: 600, height: 600 })).toBe(0.5);
  expect(fitScale({ width: 800, height: 1200 }, { width: 600, height: 300 })).toBe(0.25);
  expect(fitScale({ width: 20, height: 20 }, { width: 600, height: 300 })).toBe(1);
});

test("zoom stays bounded and pans never expose an empty pane", () => {
  expect(zoomScale(1, 1.2)).toBe(1.2);
  expect(zoomScale(0.05, 0.1)).toBe(0.05);
  expect(zoomScale(32, 2)).toBe(32);
  expect(panLimit(400, 1200, 600)).toBe(300);
  expect(panLimit(-400, 1200, 600)).toBe(-300);
  expect(panLimit(20, 200, 600)).toBe(0);
});
