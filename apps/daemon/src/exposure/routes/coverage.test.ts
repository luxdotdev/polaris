import { expect, test } from "bun:test";
import { routeCoverage } from "./coverage.ts";
import type { Coverage } from "./matcher.ts";

test.each<[string, string, Coverage]>([
  ["/team/:id", "/team/[id]", "yes"],
  ["/team/:path*", "/team/[...slug]", "yes"],
  ["/team/:path*", "/team/[[...slug]]", "yes"],
  ["/team/:id", "/team/[...slug]", "unknown"],
  ["/team/:path*", "/team", "yes"],
  ["/(.*)", "/docs/[[...slug]]", "yes"],
  ["/team/1", "/team/[id]", "unknown"],
  ["/", "/team/[id]", "no"],
  ["/(team|org)", "/[slug]", "unknown"],
  ["/team", "/[a]/[b]", "no"],
  ["/team/:id(\\d+)", "/team/[id]", "unknown"],
  ["/team/:id(\\d+)", "/team/42", "yes"],
  ["/dashboard/:path*", "/blog/[slug]", "no"],
  ["/(admin|staff)/:path*", "/guest/[id]", "no"],
  ["/(admin|staff)/:path*", "/admin/[id]", "yes"],
  ["/((?!api|_next).*)", "/api/[route]", "no"],
  ["/((?!api|_next).*)", "/team/[id]", "yes"],
  ["/((?!api|_next).*)", "/[locale]", "unknown"],
])("%s covers %s: %s", (matcher, route, expected) => {
  expect(routeCoverage(matcher)(route)).toBe(expected);
});

test("a route with more optional catch-alls than the variant cap is unknown, not expanded", () => {
  const route = (count: number) =>
    Array.from({ length: count }, (_, at) => `/[[...s${at}]]`).join("");

  expect(routeCoverage("/(.*)")(route(4))).toBe("unknown");
  expect(routeCoverage("/(.*)")(route(30))).toBe("unknown");
  expect(routeCoverage("/(.*)")("/[[...a]]/[[...b]]/[[...c]]")).toBe("yes");
});
