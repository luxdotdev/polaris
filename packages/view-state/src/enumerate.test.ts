import { describe, expect, test } from "bun:test";
import { combinations, forEveryCombination } from "./enumerate.testing.ts";

describe("forEveryCombination", () => {
  test("visits the whole product, each combination once", () => {
    const seen = combinations({ a: [1, 2, 3], b: ["x", "y"], c: [true, false] }).map((c) =>
      JSON.stringify(c)
    );

    expect([seen.length, new Set(seen).size]).toEqual([12, 12]);
  });

  test("names each failed combination and how many failed", () => {
    const run = () =>
      forEveryCombination({ loading: [false, true], error: [null, "boom"] }, (c) => {
        if (c.loading && c.error !== null) throw new Error("two views at once");
      });

    expect(run).toThrow(
      '1 of 4 combinations failed:\n  loading=true, error="boom"\n    two views at once'
    );
  });

  test("passes, returning the count, when every combination holds", () => {
    expect(forEveryCombination({ a: [1, 2], b: [3] }, () => undefined)).toBe(2);
  });

  test("an empty domain fails loudly instead of passing with nothing checked", () => {
    expect(() => forEveryCombination({ a: [1, 2], b: [] }, () => undefined)).toThrow(
      'The domain "b" is empty'
    );
  });

  test("inline domains keep their literals, so a viewOf takes them without `as const`", () => {
    const placeholderOf = (input: {
      wait: "none" | "fetching" | "failed";
      place: "none" | "connected";
    }) => (input.wait === "none" && input.place === "connected" ? "Ready" : "Waiting");

    // Typechecked by `bun run typecheck`: widened to string, this call would not compile.
    const count = forEveryCombination(
      { wait: ["none", "fetching", "failed"], place: ["none", "connected"] },
      (input) => {
        expect(["Ready", "Waiting"]).toContain(placeholderOf(input));
      }
    );

    expect(count).toBe(6);
  });
});
