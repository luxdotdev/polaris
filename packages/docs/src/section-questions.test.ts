import { expect, test } from "bun:test";
import { join } from "node:path";
import { readPages, siteOrigin } from "./build";
import { readPageQuestions, sectionHash, sectionTexts, staleSections } from "./section-questions";

const contentDir = join(import.meta.dirname, "../../../apps/site/content/docs");

// A docs edit that changes a section's text fails here until its questions are rewritten (see README).
test("every section has questions written from its current text", async () => {
  const pages = await readPages(contentDir, siteOrigin);

  const stale = await Promise.all(
    pages.map(async (page) => staleSections(sectionTexts(page), await readPageQuestions(page.slug)))
  );

  const lines = stale.flat().map((entry) => `${entry.slug}#${entry.anchor}: ${entry.reason}`);

  if (lines.length > 0)
    console.log(
      `Regenerate these sections' questions (packages/docs/README.md, "Section questions"):\n${lines.join("\n")}`
    );

  expect(lines).toEqual([]);
});

test("a section is stale when its text changed or it has no questions", () => {
  const section = {
    slug: "install",
    title: "Install",
    heading: "Next",
    markdown: "## Next\n\nRead on.",
  };

  const stored = { "": { hash: "0", questions: ["how"] } };
  const current = { next: { hash: sectionHash(section.markdown), questions: ["what now"] } };

  const sections = [
    { ...section, anchor: "next" },
    { ...section, anchor: "", markdown: "# Install" },
  ];

  expect(staleSections(sections, { ...stored, ...current })).toEqual([
    { slug: "install", anchor: "", reason: "section text changed" },
  ]);
  expect(staleSections(sections, current).map((entry) => entry.reason)).toEqual(["no questions"]);
});
