/** Builds the docs bundle from the site's MDX: every page as Markdown, its sections, the BM25 index and synonyms. */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { type FieldText, buildIndex } from "./bm25";
import type { BundleJson, BundlePage } from "./bundle";
import { docUrl, pageMarkdown, sectionSpans } from "./markdown";
import { docGroups } from "./pages";
import { porterStem } from "./porter";
import { type SynonymTable, synonymTable } from "./synonyms";
import { type Stemmer, tokenize } from "./tokenize";

export type BuildOptions = {
  /** The folder of `<slug>.mdx` files: apps/site/content/docs. */
  readonly contentDir: string;
  /** The glossary whose _Avoid_ words become synonyms: CONTEXT.md. */
  readonly glossaryPath: string;
  readonly origin: string;
  readonly version: string;
  readonly commit: string;
};

export const siteOrigin = "https://polaris.lux.dev";

/** A glossary synonym is dropped when the docs already use its word in more sections than this share. */
const commonWordShare = 0.03;

/** Every docs page as Markdown, in reading order. */
export async function readPages(contentDir: string, origin: string): Promise<BundlePage[]> {
  const entries = docGroups.flatMap((group) =>
    group.pages.map((page) => ({ ...page, group: group.title }))
  );

  return Promise.all(
    entries.map(async (entry) => {
      const source = await readFile(join(contentDir, `${entry.slug}.mdx`), "utf8");

      return {
        slug: entry.slug,
        title: entry.title,
        description: entry.description,
        group: entry.group,
        keywords: [...(entry.keywords ?? [])],
        url: docUrl(origin, entry.slug),
        markdown: pageMarkdown(entry, source, origin),
      };
    })
  );
}

function fieldTexts(pages: readonly BundlePage[], sections: BundleJson["sections"]): FieldText[] {
  return sections.map((section) => {
    // SAFETY: each section was made from `pages[section.page]`.
    const page = pages[section.page] as BundlePage;

    return {
      title: page.title,
      heading: section.anchor === "" ? "" : section.heading,
      keywords: page.keywords.join(" "),
      description: page.description,
      body: page.markdown.slice(section.start, section.end),
    };
  });
}

/** Drops synonyms for words the docs already use widely: the expansion would only add noise. */
function rareOnly(
  table: SynonymTable,
  texts: readonly FieldText[],
  stem: Stemmer,
  share: number
): SynonymTable {
  const seen = new Map<string, number>();

  for (const text of texts)
    for (const token of new Set(tokenize(`${text.heading} ${text.body}`, stem)))
      seen.set(token, (seen.get(token) ?? 0) + 1);

  const limit = texts.length * share;

  return Object.fromEntries(
    Object.entries(table).filter(([key]) => key.includes(" ") || (seen.get(key) ?? 0) <= limit)
  );
}

/** Sections, index and synonyms for already-read pages; the stemmer must match the one search uses. */
export function assemble(
  pages: readonly BundlePage[],
  glossary: string,
  stem: Stemmer = porterStem,
  share = commonWordShare
): Pick<BundleJson, "sections" | "index" | "synonyms"> {
  const sections = pages.flatMap((page, index) =>
    sectionSpans(page.markdown, page.title).map((span) => ({
      page: index,
      heading: span.heading,
      anchor: span.anchor,
      start: span.start,
      end: span.end,
    }))
  );

  const texts = fieldTexts(pages, sections);

  return {
    sections,
    index: buildIndex(texts, stem),
    synonyms: rareOnly(synonymTable(glossary, stem), texts, stem, share),
  };
}

export async function buildBundle(options: BuildOptions): Promise<BundleJson> {
  const pages = await readPages(options.contentDir, options.origin);
  const glossary = await readFile(options.glossaryPath, "utf8");

  return {
    format: 2,
    version: options.version,
    commit: options.commit,
    origin: options.origin,
    pages,
    ...assemble(pages, glossary),
  };
}
