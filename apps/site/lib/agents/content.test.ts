import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { docPages } from "../../components/docs/pages";
import { docMarkdown, docMarkdownUrl, llmsTxt } from "./content";

const root = join(import.meta.dirname, "../..");

describe("the docs as Markdown", () => {
  // Catches a docs page whose MDX doesn't parse, or a new component that leaks as raw JSX.
  test.each(docPages.map((page) => page.slug))("%s converts with no JSX left", async (slug) => {
    const markdown = await docMarkdown(slug, root);
    const prose = (markdown ?? "").replace(/```[\s\S]*?```/g, "").replace(/`[^`\n]*`/g, "");

    expect(markdown).toStartWith("# ");
    expect(prose).not.toMatch(/<\/?[A-Z][A-Za-z]*[\s/>]/);
    expect(prose).not.toMatch(/^(import|export) /m);
  });

  test("an unknown slug has no Markdown", async () => {
    expect(await docMarkdown("no-such-page", root)).toBeUndefined();
  });

  test("llms.txt links every docs page's Markdown", () => {
    const text = llmsTxt();
    const missing = docPages.filter((page) => !text.includes(`(${docMarkdownUrl(page.slug)})`));

    expect(missing.map((page) => page.slug)).toEqual([]);
  });
});
