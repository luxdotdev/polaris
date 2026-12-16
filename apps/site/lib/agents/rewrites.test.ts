import { describe, expect, test } from "bun:test";
import { siteConfig as config } from "../../next.config";

// SAFETY: next.config.ts returns the object form of rewrites, with beforeFiles.
const rewrites = (await config.rewrites!()) as {
  beforeFiles: Array<{ source: string; destination: string; has?: unknown[] }>;
};

const headers = await config.headers!();

/** Where a path goes, as path-to-regexp would match the config's literal alternations. */
function destination(path: string, markdown: boolean) {
  for (const rule of rewrites.beforeFiles) {
    if (Boolean(rule.has) !== markdown) continue;

    const pattern = rule.source
      .replace(/\\\\\./g, "\\.")
      .replace(/:(\w+)\(([^)]+)\)/g, "(?<$1>$2)")
      .replace(/:(\w+)/g, "(?<$1>[^/]+)");

    const match = new RegExp(`^${pattern}$`).exec(path);

    if (match)
      return rule.destination.replace(/:(\w+)/g, (_, name: string) => match.groups?.[name] ?? "");
  }

  return undefined;
}

describe("Markdown for agents", () => {
  test.each([
    ["/about.md", false, "/md/pages/about"],
    ["/privacy", true, "/md/pages/privacy"],
    ["/contact", true, "/md/pages/contact"],
    ["/download/mac", true, "/md/download/mac"],
    ["/download/windows", true, "/md/download/windows"],
  ])("%s (Accept: text/markdown %p) goes to %s", (path, markdown, expected) => {
    expect(destination(path, markdown)).toBe(expected);
  });

  test("a browser asking for /download/mac gets the download, not Markdown", () => {
    expect(destination("/download/mac", false)).toBeUndefined();
  });

  test("pages that answer Markdown vary on Accept, and the home page links the API catalog", () => {
    const vary = headers
      .filter((rule) => rule.headers.some((h) => h.key === "Vary"))
      .map((r) => r.source);

    expect(vary).toContain("/:page(about|contact|privacy)");
    expect(vary).toContain("/download/:os(mac|windows)");
    expect(
      headers.filter((rule) => rule.source === "/").flatMap((rule) => rule.headers)
    ).toContainEqual({
      key: "Link",
      value: '</.well-known/api-catalog>; rel="api-catalog"',
    });
  });
});
