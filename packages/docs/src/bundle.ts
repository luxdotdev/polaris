/** The docs bundle's shape: pages, their sections, the BM25 index, and the release it was built from. */
import { Schema } from "effect";

export const fieldNames = [
  "title",
  "heading",
  "keywords",
  "description",
  "body",
  "questions",
] as const;

export type Field = (typeof fieldNames)[number];

export const BundlePage = Schema.Struct({
  slug: Schema.String,
  title: Schema.String,
  description: Schema.String,
  group: Schema.String,
  keywords: Schema.Array(Schema.String),
  url: Schema.String,
  /** The page as served at `<url>.md`. */
  markdown: Schema.String,
});

/** A section of a page, at `markdown.slice(start, end)` of its page. */
export const BundleSection = Schema.Struct({
  page: Schema.Number,
  heading: Schema.String,
  anchor: Schema.String,
  start: Schema.Number,
  end: Schema.Number,
});

export const BundleIndex = Schema.Struct({
  /** Per field (in `fieldNames` order), each section's length in tokens. */
  lengths: Schema.Array(Schema.Array(Schema.Number)),
  /** Per term, flat triples of section, field and term frequency. */
  postings: Schema.Record(Schema.String, Schema.Array(Schema.Number)),
});

export const BundleJson = Schema.Struct({
  format: Schema.Literal(2),
  version: Schema.String,
  commit: Schema.String,
  origin: Schema.String,
  pages: Schema.Array(BundlePage),
  sections: Schema.Array(BundleSection),
  index: BundleIndex,
  /** Stemmed phrase to stemmed expansions: what users say for the docs' words. */
  synonyms: Schema.Record(Schema.String, Schema.Array(Schema.String)),
});

export type BundleJson = typeof BundleJson.Type;

export type BundlePage = typeof BundlePage.Type;

/** A section with its page's facts and its own Markdown. */
export type Section = {
  readonly id: number;
  readonly slug: string;
  readonly title: string;
  readonly heading: string;
  /** The heading's id on the web page; "" for the page's opening text. */
  readonly anchor: string;
  readonly url: string;
  readonly markdown: string;
};
