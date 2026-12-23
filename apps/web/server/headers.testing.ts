/** Prints each path's response headers as JSON. Next's testing import patches its whole process. */
import "next/dist/server/node-environment-baseline.js";
import { unstable_getResponseFromNextConfig } from "next/experimental/testing/server";
import { webConfig } from "./next.config.ts";

const served = await Promise.all(
  process.argv.slice(2).map(async (path) => {
    const response = await unstable_getResponseFromNextConfig({
      url: `https://app.example.test${path}`,
      nextConfig: webConfig(() => "default-src 'none'"),
    });

    return [path, Object.fromEntries(response.headers)] as const;
  })
);

process.stdout.write(JSON.stringify(Object.fromEntries(served)));
