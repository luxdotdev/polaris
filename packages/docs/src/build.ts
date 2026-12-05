/** Builds the docs bundle from the site's MDX: every page as Markdown, its sections, and the BM25 index. */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { buildIndex } from "./bm25";
import type { BundleJson } from "./bundle";
import { docUrl, pageMarkdown, sectionSpans } from "./markdown";
import { docGroups } from "./pages";

export type BuildOptions = {
  /** The folder of `<slug>.mdx` files: apps/site/content/docs. */
  readonly contentDir: string;
  readonly origin: string;
  readonly version: string;
  readonly commit: string;
};

export const siteOrigin = "https://polaris.lux.dev";

export async function buildBundle(options: BuildOptions): Promise<BundleJson> {
  const entries = docGroups.flatMap((group) =>
    group.pages.map((page) => ({ ...page, group: group.title }))
  );

  const pages = await Promise.all(
    entries.map(async (entry) => {
      const source = await readFile(join(options.contentDir, `${entry.slug}.mdx`), "utf8");

      return {
        slug: entry.slug,
        title: entry.title,
        description: entry.description,
        group: entry.group,
        keywords: [...(entry.keywords ?? [])],
        url: docUrl(options.origin, entry.slug),
        markdown: pageMarkdown(entry, source, options.origin),
      };
    })
  );

  const sections = pages.flatMap((page, index) =>
    sectionSpans(page.markdown, page.title).map((span) => ({
      page: index,
      heading: span.heading,
      anchor: span.anchor,
      start: span.start,
      end: span.end,
    }))
  );

  const index = buildIndex(
    sections.map((section) => {
      // SAFETY: each section was made from `pages[section.page]` just above.
      const page = pages[section.page] as (typeof pages)[number];

      return {
        title: page.title,
        heading: section.anchor === "" ? "" : section.heading,
        keywords: page.keywords.join(" "),
        description: page.description,
        body: page.markdown.slice(section.start, section.end),
      };
    })
  );

  const { contentDir: _, ...facts } = options;

  return { format: 1, ...facts, pages, sections, index };
}
