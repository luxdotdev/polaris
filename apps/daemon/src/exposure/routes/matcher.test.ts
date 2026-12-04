import { expect, test } from "bun:test";
import { MAX_MATCHED_PATH, pathMatcher } from "./matcher.ts";

test.each([
  ["/dashboard/:path*", "/dashboard", true],
  ["/dashboard/:path*", "/dashboard/a/b", true],
  ["/dashboard/:path*", "/dashboards", false],
  ["/team/:id", "/team/1", true],
  ["/team/:id", "/team/1/x", false],
  ["/docs/:rest+", "/docs", false],
  ["/docs/:rest+", "/docs/a/b", true],
  ["/team/:id/settings", "/team//settings", false],
  ["/a/(.*)/b", "/a/x/y/b", true],
  ["/a/(.*)/b", "/a/x/y/c", false],
  [`/${"(.*)".repeat(8)}Z`, "/aZ", true],
  ["/account(.*)", "/account/settings", true],
  ["/((?!api|_next/static|favicon.ico).*)", "/api/orders", false],
  ["/((?!api|_next/static|favicon.ico).*)", "/dashboard", true],
  ["/a.b", "/axb", false],
])("%s matches %s: %s", (matcher, path, expected) => {
  expect(pathMatcher(matcher)(path)).toBe(expected);
});

test("a checkout's regex syntax is matched literally, so it can't stall the Daemon", () => {
  const hostile = pathMatcher("/(a+)+$");
  const started = performance.now();

  expect(hostile(`/${"a".repeat(40)}!`)).toBe(false);
  expect(hostile("/(a+)+$")).toBe(true);
  expect(performance.now() - started).toBeLessThan(50);
});

test("adjacent wildcards match in linear time: eight `(.*)` against a long path that misses", () => {
  const adjacent = pathMatcher(`/${"(.*)".repeat(8)}Z`);
  const started = performance.now();

  expect(adjacent(`/${"a".repeat(40)}`)).toBe(false);
  expect(adjacent(`/${"a".repeat(MAX_MATCHED_PATH - 1)}`)).toBe(false);
  expect(performance.now() - started).toBeLessThan(50);
});

test("a path longer than the cap matches nothing", () => {
  expect(pathMatcher("/(.*)")(`/${"a".repeat(MAX_MATCHED_PATH)}`)).toBe(false);
});
