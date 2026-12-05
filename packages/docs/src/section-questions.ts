/** The questions written for each section (packages/docs/questions/<slug>.json), and whether each set is current. */
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { Schema } from "effect";
import type { BundlePage } from "./bundle";
import { sectionSpans } from "./markdown";

export const questionsDir = join(import.meta.dirname, "../questions");

/** One page's file: section anchor ("" for the opening text) to its questions and the hash they were written from. */
export const PageQuestions = Schema.Record(
  Schema.String,
  Schema.Struct({ hash: Schema.String, questions: Schema.Array(Schema.String) })
);

export type PageQuestions = typeof PageQuestions.Type;

const decode = Schema.decodeUnknownSync(Schema.fromJsonString(PageQuestions));

export type SectionText = {
  readonly slug: string;
  readonly title: string;
  readonly anchor: string;
  readonly heading: string;
  readonly markdown: string;
};

export const sectionHash = (markdown: string): string =>
  createHash("sha256").update(markdown.trim()).digest("hex").slice(0, 16);

export function sectionTexts(page: BundlePage): SectionText[] {
  return sectionSpans(page.markdown, page.title).map((span) => ({
    slug: page.slug,
    title: page.title,
    anchor: span.anchor,
    heading: span.heading,
    markdown: page.markdown.slice(span.start, span.end).trim(),
  }));
}

/** A page's stored questions; empty when it has no file yet. */
export async function readPageQuestions(slug: string, dir = questionsDir): Promise<PageQuestions> {
  const text = await readFile(join(dir, `${slug}.json`), "utf8").catch(() => undefined);

  return text === undefined ? {} : decode(text);
}

export type Stale = { readonly slug: string; readonly anchor: string; readonly reason: string };

/** Sections whose questions are missing or were written from different text. */
export function staleSections(sections: readonly SectionText[], stored: PageQuestions): Stale[] {
  return sections.flatMap((section) => {
    const entry = stored[section.anchor];

    if (entry === undefined || entry.questions.length === 0)
      return [{ slug: section.slug, anchor: section.anchor, reason: "no questions" }];

    return entry.hash === sectionHash(section.markdown)
      ? []
      : [{ slug: section.slug, anchor: section.anchor, reason: "section text changed" }];
  });
}
