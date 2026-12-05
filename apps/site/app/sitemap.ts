import type { MetadataRoute } from "next";
import { docPages } from "../components/docs/pages";
import { site } from "../components/links";
import { sitePages } from "../components/site-pages";
import { docSourcePath, docUrl } from "../lib/agents";
import { lastModified } from "../lib/agents/last-modified";

export default function sitemap(): MetadataRoute.Sitemap {
  return [
    { url: `${site.origin}/`, changeFrequency: "weekly", priority: 1 },
    { url: `${site.origin}/docs`, changeFrequency: "weekly", priority: 0.8 },
    ...sitePages.map((page) => ({
      url: `${site.origin}/${page.slug}`,
      lastModified: page.updated,
      changeFrequency: "yearly" as const,
      priority: 0.3,
    })),
    ...docPages.map((page) => ({
      url: docUrl(page.slug),
      lastModified: lastModified(docSourcePath(page.slug)),
      changeFrequency: "monthly" as const,
      priority: 0.6,
    })),
  ];
}
