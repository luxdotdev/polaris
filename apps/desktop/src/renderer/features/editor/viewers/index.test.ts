import { expect, test } from "bun:test";
import { viewerFor } from "./index.ts";

test.each([
  ["image/png", "image"],
  ["image/svg+xml", "image"],
  ["application/pdf", "pdf"],
  ["audio/mpeg", "media"],
  ["video/mp4", "media"],
  ["application/zip", "hex"],
  ["application/octet-stream", "hex"],
  ["text/plain", "text"],
  ["application/json", "text"],
  ["application/xml", "text"],
  ["application/yaml", "text"],
  ["text/typescript; charset=utf-8", "text"],
] as const)("%s routes to %s regardless of extension", (mimeType, kind) => {
  expect(viewerFor({ path: "/misleading.ts", mimeType })).toBe(kind);
});
