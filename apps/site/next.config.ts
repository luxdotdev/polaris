import { join } from "node:path";
import { withBotId } from "botid/next/config";
import type { NextConfig } from "next";

// The monorepo root: @polaris/ui's styles and design/assets live outside apps/site.
const root = join(import.meta.dirname, "../..");

const config: NextConfig = {
  reactStrictMode: true,
  transpilePackages: ["@polaris/ui", "@polaris/protocol"],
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
};

export default withBotId(config);
