/** The docs bundle and its search: runs in the Daemon and in the browser, with no network and no native code. */
import { Schema } from "effect";
import { type Scorer, type Tuning, defaultTuning, scorer } from "./bm25";
import { type BundlePage, BundleJson, type Section } from "./bundle";
import { queryTerms } from "./query";
import type { SynonymTable } from "./synonyms";

export { type BundlePage, BundleJson, type Section, fieldNames } from "./bundle";

export { slugify } from "./slugify";

export { tokenize } from "./tokenize";

export type DocsBundle = {
  readonly json: BundleJson;
  readonly version: string;
  readonly commit: string;
  readonly sections: readonly Section[];
  readonly synonyms: SynonymTable;
  readonly score: Scorer;
  readonly tuning: Tuning;
};

export type SearchResult = Section & { readonly score: number };

export type DocsPage = BundlePage & { readonly sections: readonly Section[] };

const decode = Schema.decodeUnknownSync(Schema.fromJsonString(BundleJson));

function hydrate(json: BundleJson): Section[] {
  return json.sections.map((section, id) => {
    // SAFETY: the builder only writes sections whose page index is in `pages`.
    const page = json.pages[section.page] as BundlePage;
    const hash = section.anchor === "" ? "" : `#${section.anchor}`;

    return {
      id,
      slug: page.slug,
      title: page.title,
      heading: section.heading,
      anchor: section.anchor,
      url: `${page.url}${hash}`,
      markdown: page.markdown.slice(section.start, section.end).trim(),
    };
  });
}

/** Reads a bundle from the text of docs-bundle.json; throws when it is not a docs bundle. */
export function loadBundle(text: string, tuning: Tuning = defaultTuning): DocsBundle {
  return fromJson(decode(text), tuning);
}

/** A bundle from its already-decoded JSON, for the builder and the benchmark. */
export function fromJson(json: BundleJson, tuning: Tuning = defaultTuning): DocsBundle {
  return {
    json,
    version: json.version,
    commit: json.commit,
    sections: hydrate(json),
    synonyms: json.synonyms,
    score: scorer(json.index, tuning),
    tuning,
  };
}

/** The sections that best answer `query`, best first. */
export function search(
  bundle: DocsBundle,
  query: string,
  options: { readonly limit?: number } = {}
): SearchResult[] {
  const scores = bundle.score(queryTerms(query, bundle.synonyms, bundle.tuning));

  for (const [id, score] of scores)
    if (bundle.sections[id]?.anchor === "") scores.set(id, score * bundle.tuning.introBoost);

  return [...scores]
    .toSorted((a, b) => b[1] - a[1])
    .slice(0, options.limit ?? 5)
    .flatMap(([id, score]) => {
      const section = bundle.sections[id];

      return section === undefined ? [] : [{ ...section, score }];
    });
}

/** A page by slug, with its sections; undefined when there is no such page. */
export function page(bundle: DocsBundle, slug: string): DocsPage | undefined {
  const found = bundle.json.pages.find((entry) => entry.slug === slug);

  if (found === undefined) return undefined;

  return { ...found, sections: bundle.sections.filter((section) => section.slug === slug) };
}
