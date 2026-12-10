import { expect, test } from "bun:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { pathToRegexp } from "path-to-regexp";
import { anyOf, routeCoverage } from "./coverage.ts";
import { pathMatcher } from "./matcher.ts";

/** Strict, case-sensitive path-to-regexp v6 oracle. */
function compileStrict(matcher: string): RegExp | null {
  try {
    const re = pathToRegexp(matcher, [], { delimiter: "/", sensitive: true, strict: true });

    return new RegExp(re.source);
  } catch {
    return null;
  }
}

/** Next.js middleware compilation (`tryToParsePath` -> `new RegExp(tokensToRegexp(tokens).source)`). */
function compileNext(matcher: string): RegExp | null {
  try {
    return new RegExp(pathToRegexp(matcher).source);
  } catch {
    return null;
  }
}

function assertPathAgrees(
  matcher: string,
  path: string,
  compile: (m: string) => RegExp | null = compileStrict
) {
  const got = pathMatcher(matcher)(path);

  if (got === "unknown") return;

  const oracle = compile(matcher);
  expect(oracle !== null, `oracle-compiles:${matcher}`).toBe(true);

  if (oracle !== null)
    expect(got === "yes", `agrees-with-path-to-regexp:${matcher}:${path}`).toBe(oracle.test(path));
}

const slashAtom = gen.constantFrom(
  "/team",
  "/api",
  "/admin",
  "/report",
  "/a.b",
  "/a-b",
  "/:id",
  "/:id?",
  "/:path*",
  "/:rest+",
  "/:id(\\d+)",
  "/:id(\\d{1,})",
  "/:id([^/]+)",
  "/:id([^\\/]+)",
  "/:path(.*)",
  "/:path(.+)",
  "/(.*)",
  "/(.+)",
  "/(admin|staff)",
  "/(a|b)"
);

const matcherGen = gen.oneOf(
  gen.constantFrom("/report.:ext", "/report.:ext?"),
  gen.array(slashAtom, { minLength: 1, maxLength: 3 }).map((parts) => parts.join("")),
  gen
    .array(gen.constantFrom("api", "_next", "favicon.ico", "favicon\\.ico", "a/b"), {
      minLength: 1,
      maxLength: 3,
    })
    .map((alts) => `/((?!${alts.join("|")}).*)`)
);

const cleanSegment = gen.constantFrom(
  "team",
  "api",
  "admin",
  "staff",
  "report",
  "report.pdf",
  "favicon.ico",
  "faviconxico",
  "1",
  "42",
  "a",
  "b",
  "a-b"
);

const pathGen = gen.oneOf(
  gen.constantFrom("/", "/a//b"),
  gen.array(cleanSegment, { minLength: 1, maxLength: 4 }).map((segs) => `/${segs.join("/")}`)
);

const routeSegment = gen.constantFrom(
  "team",
  "api",
  "admin",
  "guest",
  "report",
  "1",
  "a",
  "b",
  "[id]",
  "[...slug]",
  "[[...slug]]"
);

const routeGen = gen.oneOf(
  gen.constantFrom("/", "/team/[id]", "/team/[...slug]", "/team/[[...slug]]", "/api/[route]"),
  gen.array(routeSegment, { minLength: 1, maxLength: 3 }).map((segs) => `/${segs.join("/")}`)
);

const CONCRETE_SEGMENTS = ["1", "42", "a", "api", "admin", "guest", "favicon.ico"] as const;

function sampleConcretePaths(route: string): ReadonlyArray<string> {
  if (route === "/") return ["/"];
  let paths = [""];

  for (const seg of route.split("/").slice(1)) {
    if (/^\[\[\.\.\.[^\]]+\]\]$/.test(seg))
      paths = paths.flatMap((p) => [p, `${p}/1`, `${p}/api`, `${p}/a/b`]);
    else if (/^\[\.\.\.[^\]]+\]$/.test(seg))
      paths = paths.flatMap((p) => [`${p}/1`, `${p}/api`, `${p}/a/b`]);
    else if (/^\[[^\].]+\]$/.test(seg))
      paths = paths.flatMap((p) => CONCRETE_SEGMENTS.map((s) => `${p}/${s}`));
    else paths = paths.map((p) => `${p}/${seg}`);

    if (paths.length > 48) paths = paths.slice(0, 48);
  }

  return [...new Set(paths.map((p) => p || "/"))];
}

propTest(
  "pathMatcher agrees with strict path-to-regexp whenever it answers yes or no",
  property(matcherGen, pathGen, (matcher, path) => {
    assertPathAgrees(matcher, path, compileStrict);
  })
);

propTest(
  "routeCoverage yes/no holds for every sampled concrete path against pathMatcher and path-to-regexp",
  property(matcherGen, routeGen, (matcher, route) => {
    const cov = routeCoverage(matcher)(route);

    if (cov === "unknown") return;

    const oracle = compileStrict(matcher);
    expect(oracle !== null, `oracle-compiles:${matcher}`).toBe(true);
    const pm = pathMatcher(matcher);

    for (const concrete of sampleConcretePaths(route)) {
      expect(pm(concrete), `concrete-matches-pathMatcher:${matcher}:${route}:${concrete}`).toBe(
        cov
      );

      if (oracle !== null)
        expect(
          oracle.test(concrete),
          `concrete-matches-oracle:${matcher}:${route}:${concrete}`
        ).toBe(cov === "yes");
    }
  })
);

propTest(
  "anyOf over two routeCoverages agrees with union of path-to-regexp oracles on sampled concrete paths",
  property(matcherGen, matcherGen, routeGen, (m1, m2, route) => {
    const cov = anyOf([routeCoverage(m1), routeCoverage(m2)])(route);

    if (cov === "unknown") return;

    const o1 = compileStrict(m1);
    const o2 = compileStrict(m2);
    expect(o1 !== null && o2 !== null, "both-oracles-compile").toBe(true);

    if (o1 === null || o2 === null) return;

    for (const concrete of sampleConcretePaths(route))
      expect(
        o1.test(concrete) || o2.test(concrete),
        `anyOf-agrees-with-oracle:${m1}|${m2}:${route}:${concrete}`
      ).toBe(cov === "yes");
  })
);

// Known matcher divergences vs path-to-regexp v6 / Next.js; pinned as test.failing until fixed.

test.failing("known bug: matcher-dot-prefix-allows-dots", () => {
  assertPathAgrees("/report.:ext", "/report.tar.gz", compileStrict);
});

test.failing("known bug: matcher-optional-root-param-misses-slash", () => {
  assertPathAgrees("/:path*", "/", compileNext);
});

test.failing("known bug: matcher-adjacent-params-accepted", () => {
  assertPathAgrees("/:id:id", "/ab", compileStrict);
});

test.failing("known bug: matcher-exclusion-ignores-leading-slash", () => {
  assertPathAgrees("/((?!api).*)", "api", compileStrict);
});
