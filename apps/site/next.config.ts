import { join } from "node:path";
import createMDX from "@next/mdx";
import { withBotId } from "botid/next/config";
import type { NextConfig } from "next";
import { withWorkflow } from "workflow/next";
import { apiCatalogLink } from "./lib/agents/api-catalog";

// The monorepo root: @polaris/ui's styles and design/assets live outside apps/site.
const root = join(import.meta.dirname, "../..");

// Agents that ask for Markdown get it on the same URL (Accept negotiation); `.md` URLs always do.
const wantsMarkdown = [{ type: "header" as const, key: "accept", value: ".*text/markdown.*" }];

const config: NextConfig = {
  reactStrictMode: true,
  pageExtensions: ["ts", "tsx", "mdx"],
  transpilePackages: [
    "@polaris/ui",
    "@polaris/protocol",
    "@polaris/docs",
    "@polaris/client",
    "@polaris/telemetry",
    "@polaris/feedback",
  ],
  turbopack: { root },
  outputFileTracingRoot: root,
  // Up to 5760: feature shots are cropped ~2× and shown on Retina screens.
  images: {
    formats: ["image/avif", "image/webp"],
    qualities: [75, 85],
    deviceSizes: [640, 750, 828, 1080, 1200, 1920, 2048, 3840, 5760],
  },
  // Type checking runs in the monorepo's `typecheck` task (tsc -p .).
  typescript: { ignoreBuildErrors: true },
  // The web app lives on its own origin (ADR 0149); Next carries the query string over.
  redirects: async () => [
    { source: "/app/:path*", destination: "https://app.polaris.lux.dev/:path*", permanent: true },
  ],
  rewrites: async () => ({
    beforeFiles: [
      // These handlers need the Node socket peer, which App Router Requests do not expose.
      {
        source: "/telemetry/sign-in/:action(start|callback)",
        destination: "/api/_telemetry-sign-in/:action",
      },
      { source: "/index.md", destination: "/md" },
      { source: "/docs.md", destination: "/md/docs" },
      { source: "/docs/:slug([a-z0-9-]+)\\.md", destination: "/md/docs/:slug" },
      { source: "/:page(about|contact|privacy)\\.md", destination: "/md/pages/:page" },
      { source: "/", has: wantsMarkdown, destination: "/md" },
      { source: "/docs", has: wantsMarkdown, destination: "/md/docs" },
      { source: "/docs/:slug([a-z0-9-]+)", has: wantsMarkdown, destination: "/md/docs/:slug" },
      {
        source: "/:page(about|contact|privacy)",
        has: wantsMarkdown,
        destination: "/md/pages/:page",
      },
      { source: "/download/:os(mac|windows)", has: wantsMarkdown, destination: "/md/download/:os" },
    ],
    afterFiles: [],
    fallback: [{ source: "/:path*", has: wantsMarkdown, destination: "/md/not-found" }],
  }),
  // The HTML at these URLs depends on Accept too, so shared caches must key on it.
  headers: async () => [
    ...[
      "/",
      "/docs",
      "/docs/:slug",
      "/:page(about|contact|privacy)",
      "/download/:os(mac|windows)",
    ].map((source) => ({
      source,
      headers: [{ key: "Vary", value: "Accept" }],
    })),
    // RFC 9727: any response may point at the API catalog.
    { source: "/", headers: [{ key: "Link", value: apiCatalogLink }] },
  ],
};

// The docs are MDX (content/docs); Turbopack takes remark plugins by name.
const withMDX = createMDX({ options: { remarkPlugins: ["remark-gfm"] } });

export const siteConfig = withBotId(withMDX(config));

export default withWorkflow(siteConfig);
