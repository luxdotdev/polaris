import { join } from "node:path";
import createMDX from "@next/mdx";
import { withBotId } from "botid/next/config";
import type { NextConfig } from "next";

// The monorepo root: @polaris/ui's styles and design/assets live outside apps/site.
const root = join(import.meta.dirname, "../..");

// Agents that ask for Markdown get it on the same URL (Accept negotiation); `.md` URLs always do.
const wantsMarkdown = [{ type: "header" as const, key: "accept", value: ".*text/markdown.*" }];

const config: NextConfig = {
  reactStrictMode: true,
  pageExtensions: ["ts", "tsx", "mdx"],
  transpilePackages: ["@polaris/ui", "@polaris/protocol", "@polaris/docs"],
  turbopack: { root },
  outputFileTracingRoot: root,
  images: { formats: ["image/avif", "image/webp"], qualities: [75, 85] },
  // Type checking runs in the monorepo's `typecheck` task (tsc -p .).
  typescript: { ignoreBuildErrors: true },
  rewrites: async () => ({
    beforeFiles: [
      { source: "/index.md", destination: "/md" },
      { source: "/docs.md", destination: "/md/docs" },
      { source: "/docs/:slug([a-z0-9-]+)\\.md", destination: "/md/docs/:slug" },
      { source: "/", has: wantsMarkdown, destination: "/md" },
      { source: "/docs", has: wantsMarkdown, destination: "/md/docs" },
      { source: "/docs/:slug([a-z0-9-]+)", has: wantsMarkdown, destination: "/md/docs/:slug" },
    ],
    afterFiles: [],
    fallback: [{ source: "/:path*", has: wantsMarkdown, destination: "/md/not-found" }],
  }),
  // The HTML at these URLs depends on Accept too, so shared caches must key on it.
  headers: async () =>
    ["/", "/docs", "/docs/:slug"].map((source) => ({
      source,
      headers: [{ key: "Vary", value: "Accept" }],
    })),
};

// The docs are MDX (content/docs); Turbopack takes remark plugins by name.
const withMDX = createMDX({ options: { remarkPlugins: ["remark-gfm"] } });

export default withBotId(withMDX(config));
