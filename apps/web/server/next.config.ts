import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { NextConfig } from "next";

const root = join(import.meta.dirname, "../../..");

const config: NextConfig = {
  turbopack: { root },
  outputFileTracingRoot: root,
  poweredByHeader: false,
  // As in apps/site, the workspace typecheck covers the server and renderer separately.
  typescript: { ignoreBuildErrors: true },
  rewrites: async () => [{ source: "/", destination: "/index.html" }],
  headers: async () => [
    {
      source: "/:path*",
      headers: [
        {
          key: "Content-Security-Policy",
          value: readFileSync(join(import.meta.dirname, ".csp"), "utf8"),
        },
        { key: "Referrer-Policy", value: "no-referrer" },
        { key: "X-Content-Type-Options", value: "nosniff" },
      ],
    },
  ],
};

export default config;
