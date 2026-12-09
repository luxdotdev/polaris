import { describe, expect, test } from "bun:test";
import { performanceClass } from "./performanceClass.ts";

describe("performanceClass", () => {
  test.each([
    [4, 4, "low"],
    [4, 64, "low"],
    [16, 4, "low"],
    [1, 2, "low"],
    [0, 0, "low"],
    [Number.NaN, 64, "low"],
    [5, 5, "mid"],
    [8, 16, "mid"],
    [11, 32, "mid"],
    [12, 31, "mid"],
    [12, 31.9, "mid"],
    [12, 32, "high"],
    [24, 192, "high"],
  ] as const)("cores=%s memGB=%s -> %s", (cores, memGB, expected) => {
    expect(performanceClass({ cores, memGB })).toBe(expected);
  });
});
