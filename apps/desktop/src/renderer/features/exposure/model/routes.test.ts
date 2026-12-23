/** Grouping and counting a Service's routes: the probe outranks the code, and contradictions differ. */
import type { ExposureRoute, ExposureService, ProbeOutcome, SignIn } from "@polaris/protocol";
import { describe, expect, test } from "bun:test";
import { summary } from "./copy.ts";
import { countService, groupOf, groupRoutes } from "./routes.ts";

const route = (
  signIn: SignIn,
  outcome: ProbeOutcome | null,
  method = "GET",
  path = "/x"
): ExposureRoute => ({
  method,
  path,
  signIn,
  reason: "",
  handler: { file: "src/app.ts", line: 1 },
  probe:
    outcome === null
      ? null
      : { outcome, status: outcome === "open" ? 200 : 401, url: "", sendId: null, at: 0 },
});

describe("groupOf", () => {
  test.each([
    ["required", "open", "differs"],
    ["public", "sign-in", "differs"],
    ["unclear", "open", "open"],
    ["unclear", "sign-in", "signed-in"],
    ["unclear", null, "open"],
    ["public", null, "open"],
    ["required", null, "signed-in"],
    ["required", "unreachable", "signed-in"],
    ["public", "not-found", "open"],
    ["public", "awaiting-approval", "open"],
  ] as const)("code %s, probe %s → %s", (signIn, outcome, group) => {
    expect(groupOf(route(signIn, outcome))).toBe(group);
  });
});

test("the filter matches path, handler file or exact method, and keeps the code's order", () => {
  const routes = [
    route("public", "open", "GET", "/healthz"),
    route("public", "open", "GET", "/auth/me"),
    route("public", null, "POST", "/auth/login"),
  ];

  expect(groupRoutes(routes, "auth").open.map((r) => r.path)).toEqual(["/auth/me", "/auth/login"]);
  expect(groupRoutes(routes, "post").open.map((r) => r.path)).toEqual(["/auth/login"]);
  expect(groupRoutes(routes, "pos").open).toEqual([]);
  expect(groupRoutes(routes, "app.ts").open).toHaveLength(3);
});

test("the summary's 'not yet probed' is the button's n: reachable reads, never writes", () => {
  const service: ExposureService = {
    id: "apps/api",
    name: "api",
    kind: "api",
    frameworks: ["hono"],
    dockerfile: null,
    origin: null,
    originSource: null,
    originVariable: "api.origin",
    incomplete: [],
    probedAt: null,
    routes: [
      route("public", "open"),
      route("required", "open"),
      route("public", "sign-in"),
      route("public", null, "GET"),
      route("public", null, "POST"),
      route("required", null, "GET"),
    ],
  };

  const counts = countService(service);

  expect(counts).toEqual({
    routes: 6,
    open: 4,
    confirmed: 2,
    differs: 2,
    unprobed: 1,
    writes: 1,
    unsettled: 0,
  });
  expect(summary(counts)).toBe(
    "Anyone can reach 4 of 6 routes without signing in: 2 confirmed by a probe, 1 not yet probed and 1 write (never probed). 2 routes behave differently from what the code implies."
  );
});
