import { expect, test } from "bun:test";
import { fitScale, matches, pdfError, zoomStep } from "./model.ts";

test("fit modes respect the available reading area and explicit zoom", () => {
  expect(fitScale("width", 660, 400, 612, 792)).toBe(1);
  expect(fitScale("page", 660, 428, 612, 792)).toBe(0.5);
  expect(fitScale(2, 660, 428, 612, 792)).toBe(2);
  expect(fitScale("width", 10, 10, 612, 792)).toBeGreaterThan(0);
});

test("zoom steps preserve readable bounds and round floating point drift", () => {
  expect(zoomStep(1, 1)).toBe(1.25);
  expect(zoomStep(1.25, -1)).toBe(1);
  expect(zoomStep(4, 1)).toBe(4);
  expect(zoomStep(0.25, -1)).toBe(0.25);
});

test("find returns literal case-insensitive offsets across text runs", () => {
  expect(matches("Hello PDF. hello PDF.", "HELLO")).toEqual([0, 11]);
  expect(matches("a.b a+b", "a.b")).toEqual([0]);
  expect(matches("anything", "")).toEqual([]);
  expect(matches("anything", "missing")).toEqual([]);
});

test("read failures expose a useful reason without stringifying unknown data", () => {
  expect(pdfError(new Error("Invalid PDF structure."))).toBe("Invalid PDF structure.");
  expect(pdfError({ secret: "value" })).toBe("The PDF data is incomplete or invalid.");
});
