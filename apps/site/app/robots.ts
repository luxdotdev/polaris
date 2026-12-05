import type { MetadataRoute } from "next";
import { site } from "../components/links";

// Downloads and the update feeds are binaries and app APIs; /md/ is the Markdown routes' internal path.
const disallow = ["/api/", "/download/", "/md/"];

// AI crawlers are named so they're allowed explicitly; a named crawler ignores the `*` group.
const aiCrawlers = [
  "GPTBot",
  "OAI-SearchBot",
  "ChatGPT-User",
  "ClaudeBot",
  "Claude-User",
  "Claude-SearchBot",
  "PerplexityBot",
  "Perplexity-User",
  "Google-Extended",
  "Applebot-Extended",
  "Amazonbot",
  "meta-externalagent",
  "CCBot",
  "DuckAssistBot",
  "MistralAI-User",
];

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      { userAgent: "*", allow: "/", disallow },
      { userAgent: aiCrawlers, allow: "/", disallow },
    ],
    sitemap: `${site.origin}/sitemap.xml`,
  };
}
