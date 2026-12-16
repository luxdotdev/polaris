import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { NextConfig } from "next";

const root = join(import.meta.dirname, "../../..");

export const webConfig = (readCsp: () => string): NextConfig => ({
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
          value: readCsp(),
        },
        { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
        { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
        { key: "Referrer-Policy", value: "no-referrer" },
        { key: "X-Content-Type-Options", value: "nosniff" },
      ],
    },
  ],
});

export default webConfig(() => readFileSync(join(import.meta.dirname, ".csp"), "utf8"));
