import { describe, expect, test } from "bun:test";
import { compact, dayLabel, percent, usd } from "./format";

describe("percent", () => {
  test("rounds to one decimal", () => {
    expect(percent(0.4123)).toBe("41.2%");
    expect(percent(0.001)).toBe("0.1%");
  });

  test("a nonzero share under 0.1% reads <0.1%, and zero stays 0.0%", () => {
    expect(percent(0.0004)).toBe("<0.1%");
    expect(percent(0)).toBe("0.0%");
  });
});

test("compact numbers", () => {
  expect(compact(48_213_000_000)).toBe("48.2B");
  expect(compact(412_000)).toBe("412K");
  expect(compact(9_400_000)).toBe("9.4M");
  expect(compact(9_876)).toBe("9,876");
});

test("spend", () => {
  expect(usd(1_214_000)).toBe("$1.21M");
  expect(usd(312_400)).toBe("$312K");
});

test("days", () => {
  expect(dayLabel("2026-12-08", true)).toBe("Dec 8, 2026");
});
