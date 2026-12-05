import { expect, test } from "bun:test";
import { MAX_MATCHED_PATH, pathMatcher, type Coverage } from "./matcher.ts";

test.each<[string, string, Coverage]>([
  ["/dashboard/:path*", "/dashboard", "yes"],
  ["/dashboard/:path*", "/dashboard/a/b", "yes"],
  ["/dashboard/:path*", "/dashboards", "no"],
  ["/team/:id", "/team/1", "yes"],
  ["/team/:id", "/team/1/x", "no"],
  ["/team/:id", "/team", "no"],
  ["/team/:id?", "/team", "yes"],
  ["/team/:id?", "/team/1", "yes"],
  ["/team/:id?", "/team/1/x", "no"],
  ["/team/:id(\\d+)", "/team/1", "yes"],
  ["/team/:id(\\d+)", "/team/x", "no"],
  ["/docs/:rest+", "/docs", "no"],
  ["/docs/:rest+", "/docs/a/b", "yes"],
  ["/files/:path(.*)", "/files/a/b", "yes"],
  ["/(admin|staff)/:path*", "/admin", "yes"],
  ["/(admin|staff)/:path*", "/staff/users", "yes"],
  ["/(admin|staff)/:path*", "/guest", "no"],
  ["/account(.*)", "/account/settings", "yes"],
  ["/a/(.*)/b", "/a/x/y/b", "yes"],
  ["/a/(.*)/b", "/a/x/y/c", "no"],
  ["/report.:ext?", "/report", "yes"],
  ["/report.:ext?", "/report.pdf", "yes"],
  ["/a.b", "/axb", "no"],
  ["/((?!api|_next/static|favicon.ico).*)", "/api/orders", "no"],
  ["/((?!api|_next/static|favicon.ico).*)", "/dashboard", "yes"],
  ["/((?!api|_next/static|favicon\\.ico).*)", "/faviconxico", "yes"],
  [`/${"(.*)".repeat(8)}Z`, "/aZ", "yes"],
])("%s covers %s: %s", (matcher, path, expected) => {
  expect(pathMatcher(matcher)(path)).toBe(expected);
});

test.each([
  ["/team/:id(\\w{2})", "/team/ab"],
  ["/((?!.*\\.png$).*)", "/image.png"],
  ["/((?!.*\\.png$).*)", "/dashboard"],
  ["/:locale{-:region}?", "/en"],
  ["/(a+)+$", "/aaa"],
  ["/a*", "/a"],
])("syntax outside the grammar, %s, is unknown for %s, never a guess", (matcher, path) => {
  expect(pathMatcher(matcher)(path)).toBe("unknown");
});

test("adjacent wildcards match in linear time: eight `(.*)` against a long path that misses", () => {
  const adjacent = pathMatcher(`/${"(.*)".repeat(8)}Z`);
  const started = performance.now();

  expect(adjacent(`/${"a".repeat(40)}`)).toBe("no");
  expect(adjacent(`/${"a".repeat(MAX_MATCHED_PATH - 1)}`)).toBe("no");
  expect(performance.now() - started).toBeLessThan(50);
});

test("repeated segments stay linear on a long path", () => {
  const repeated = pathMatcher("/:a*/:b+/x");
  const started = performance.now();

  expect(repeated(`/${"a/".repeat((MAX_MATCHED_PATH - 2) / 2)}`)).toBe("no");
  expect(performance.now() - started).toBeLessThan(50);
});

test.each(["/(.*)", "/((?!api).*)"])("a path longer than the cap is unknown for %s", (matcher) => {
  expect(pathMatcher(matcher)(`/${"a".repeat(MAX_MATCHED_PATH)}`)).toBe("unknown");
});
