import { expect, test } from "bun:test";
import { samplePath } from "./probe.ts";

test.each([
  ["/orders/:id/refund", "/orders/1/refund"],
  ["/users/:id(\\d+)", "/users/1"],
  ["/files/:path*", "/files/1"],
  ["/dashboard/[team]/[...rest]", "/dashboard/1/1"],
  ["/docs/[[...slug]]", "/docs/1"],
  ["/items/{itemId}", "/items/1"],
  ["/admin/*", "/admin/1"],
  ["/health", "/health"],
])("the probe sends %s as %s", (path, sent) => {
  expect(samplePath(path)).toBe(sent);
});
