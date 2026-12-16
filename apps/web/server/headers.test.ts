// The renderer's Bun test environment doesn't install Next's global AsyncLocalStorage.
import "next/dist/server/node-environment-baseline.js";
import { expect, test } from "bun:test";
import { unstable_getResponseFromNextConfig } from "next/experimental/testing/server";
import { webConfig } from "./next.config.ts";

test.each(["/", "/assets/main.js", "/api/auth/callback"])(
  "the Web App serves HSTS and isolates the opener on %s",
  async (path) => {
    const response = await unstable_getResponseFromNextConfig({
      url: `https://app.example.test${path}`,
      nextConfig: webConfig(() => "default-src 'none'"),
    });

    expect(response.headers.get("Strict-Transport-Security")).toBe(
      "max-age=63072000; includeSubDomains"
    );
    expect(response.headers.get("Cross-Origin-Opener-Policy")).toBe("same-origin");
  }
);
