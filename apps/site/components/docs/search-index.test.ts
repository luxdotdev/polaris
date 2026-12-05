import { describe, expect, test } from "bun:test";
import { docPages } from "./pages";
import { findSections, snippet } from "./search-index";

describe("docs section search", () => {
  test("finds body-only text and opens the section that contains it", () => {
    expect(docPages.some((page) => JSON.stringify(page).toLowerCase().includes("sqlite"))).toBe(
      false
    );
    const result = findSections("SQLite")[0];

    expect(result?.url).toBe("/docs/data-traces-requests#data-query-the-databases-of-the-checkout");
    expect(result?.description).toContain("Data supports Postgres, MySQL and SQLite.");
    expect(result?.heading).toBe("Data: query the databases of the checkout");
  });

  test("returns no sections for an unknown word", () => {
    expect(findSections("zxqvnonexistent")).toEqual([]);
  });

  test("snippets show query context instead of Markdown markup or code fences", () => {
    const markdown = `## A heading\n\n${"Some opening text. ".repeat(20)}\n\nUse **SQLite** with [Data](/docs/data).\n\n\x60\x60\x60sh\nhidden code\n\x60\x60\x60`;
    const result = snippet(markdown, "SQLite");

    expect(result).toStartWith("…");
    expect(result).toContain("Use SQLite with Data.");
    expect(result).not.toContain("hidden code");
    expect(result).not.toContain("/docs/data");
    expect(result.length).toBeLessThanOrEqual(182);
  });
});
