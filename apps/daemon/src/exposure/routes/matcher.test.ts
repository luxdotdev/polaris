import { expect, test } from "bun:test";
import { pathMatcher } from "./matcher.ts";

test.each([
  ["/dashboard/:path*", "/dashboard", true],
  ["/dashboard/:path*", "/dashboard/a/b", true],
  ["/dashboard/:path*", "/dashboards", false],
  ["/team/:id", "/team/1", true],
  ["/team/:id", "/team/1/x", false],
  ["/docs/:rest+", "/docs", false],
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
