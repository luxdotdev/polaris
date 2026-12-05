/** A docs page as the Markdown agents read at /docs/<slug>.md, and its sections at h2 and h3. */
import type { Heading, RootContent } from "mdast";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { Predicate } from "effect";
import { unified } from "unified";
import { slugify } from "../slugify";
import { mdxToMarkdown } from "./mdx";

export type PageInfo = {
  readonly slug: string;
  readonly title: string;
  readonly description: string;
  /** The page's group in the table of contents, such as "Hosts". */
  readonly group: string;
};

/** Where a section sits in its page's Markdown: `markdown.slice(start, end)`. */
export type SectionSpan = {
  readonly heading: string;
  /** The heading's id on the web page; "" for the text before the first h2. */
  readonly anchor: string;
  readonly depth: 1 | 2 | 3;
  readonly start: number;
  readonly end: number;
};

export const docUrl = (origin: string, slug: string): string => `${origin}/docs/${slug}`;

/** One docs page as Markdown, from its MDX source: title, summary, group and link, the body, and a footer. */
export function pageMarkdown(
  page: PageInfo,
  source: string,
  origin: string,
  options: { readonly footer?: boolean } = {}
): string {
  const body = mdxToMarkdown(source, { origin });

  return [
    `# ${page.title}`,
    "",
    `> ${page.description}`,
    "",
    `Section: ${page.group}. Web page: ${docUrl(origin, page.slug)}`,
    "",
    body,
    "",
    ...(options.footer === false
      ? []
      : [
          "---",
          "",
          `Polaris docs: ${origin}/docs. Every page as Markdown: ${origin}/llms.txt.`,
          "",
        ]),
  ].join("\n");
}

const parser = unified().use(remarkParse).use(remarkGfm);

function textOf(nodes: readonly RootContent[]): string {
  return nodes
    .map((node) => {
      if ("value" in node && Predicate.isString(node.value)) return node.value;

      return "children" in node ? textOf(node.children) : "";
    })
    .join("");
}

const isSectionHeading = (node: RootContent): node is Heading =>
  node.type === "heading" && (node.depth === 2 || node.depth === 3);

/** Splits a page's Markdown at its h2 and h3 headings; the first span runs from the top to the first of them. */
export function sectionSpans(markdown: string, title: string): SectionSpan[] {
  const headings = parser
    .parse(markdown)
    .children.filter(isSectionHeading)
    .map((node) => ({
      heading: textOf(node.children),
      depth: node.depth === 2 ? (2 as const) : (3 as const),
      start: node.position?.start.offset ?? 0,
    }));

  const starts = [{ heading: title, depth: 1 as const, start: 0 }, ...headings];

  return starts.map((entry, index) => ({
    heading: entry.heading,
    anchor: entry.depth === 1 ? "" : slugify(entry.heading),
    depth: entry.depth,
    start: entry.start,
    end: starts[index + 1]?.start ?? markdown.length,
  }));
}
