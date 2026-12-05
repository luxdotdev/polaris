import { loadBundle, search } from "@polaris/docs";
import json from "../../../../packages/docs/dist/docs-bundle.json";

const bundle = loadBundle(JSON.stringify(json));

/** Plain text around the first query word, without Markdown links, fences or heading markers. */
export function snippet(markdown: string, query: string): string {
  const text = markdown
    .replace(/```[^\n]*\n[\s\S]*?```/g, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]*>/g, " ")
    .replace(/[#*_`|>]/g, "")
    .replace(/\s+/g, " ")
    .trim();

  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const positions = words.map((word) => text.toLowerCase().indexOf(word)).filter((at) => at >= 0);
  const match = positions.length ? Math.min(...positions) : 0;
  const start = match > 60 ? text.lastIndexOf(" ", match - 40) + 1 : 0;
  const end = Math.min(text.length, start + 180);

  return `${start ? "…" : ""}${text.slice(start, end).trim()}${end < text.length ? "…" : ""}`;
}

export function findSections(query: string) {
  return search(bundle, query, { limit: 8 }).map((section) => ({
    title: section.title,
    heading: section.anchor ? section.heading : "",
    url: `/docs/${section.slug}${section.anchor ? `#${section.anchor}` : ""}`,
    group: bundle.json.pages.find((page) => page.slug === section.slug)?.group ?? "",
    description: snippet(section.markdown, query),
  }));
}
