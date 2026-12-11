import { expect, test } from "bun:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { pathToRegexp } from "path-to-regexp";
import { sourceCovers } from "./config.ts";
import { anyOf, routeCoverage } from "./coverage.ts";
import { pathMatcher } from "./matcher.ts";

/**
 * The bare source as path-to-regexp compiles it. Next.js also validates the source and widens it
 * (transport forms, `basePath`, locales); `nextWidened` and `sourceCovers` cover that step.
 */
function compileNext(matcher: string): RegExp | null {
  try {
    return new RegExp(pathToRegexp(matcher).source);
  } catch {
    return null;
  }
}

/** Every generated matcher is in the grammar: Next.js refusing it means `unknown`, else a firm answer. */
function assertPathAgrees(matcher: string, path: string) {
  const got = pathMatcher(matcher)(path);
  const oracle = compileNext(matcher);

  if (oracle === null) {
    expect(got, `refused-by-next-is-unknown:${matcher}`).toBe("unknown");

    return;
  }

  expect(got, `in-grammar-answers:${matcher}:${path}`).not.toBe("unknown");
  expect(got === "yes", `agrees-with-next:${matcher}:${path}`).toBe(oracle.test(path));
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
  gen.constantFrom("/", "/a//b", "/team/", "/a/b/", "api", "report.tar.gz"),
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
  "pathMatcher answers every generated matcher and path as Next.js does",
  property(matcherGen, pathGen, (matcher, path) => {
    assertPathAgrees(matcher, path);
  })
);

propTest(
  "routeCoverage yes/no holds for every sampled concrete path against pathMatcher and Next.js",
  property(matcherGen, routeGen, (matcher, route) => {
    const cov = routeCoverage(matcher)(route);

    if (cov === "unknown") return;

    const oracle = compileNext(matcher);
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
  "anyOf over two routeCoverages agrees with the union of Next.js matchers on sampled concrete paths",
  property(matcherGen, matcherGen, routeGen, (m1, m2, route) => {
    const cov = anyOf([routeCoverage(m1), routeCoverage(m2)])(route);

    if (cov === "unknown") return;

    const o1 = compileNext(m1);
    const o2 = compileNext(m2);
    expect(o1 !== null && o2 !== null, "both-oracles-compile").toBe(true);

    if (o1 === null || o2 === null) return;

    for (const concrete of sampleConcretePaths(route))
      expect(
        o1.test(concrete) || o2.test(concrete),
        `anyOf-agrees-with-oracle:${m1}|${m2}:${route}:${concrete}`
      ).toBe(cov === "yes");
  })
);

// Formerly divergent from Next.js (ENG-1456).

test("a `.` param holds no dot: /report.:ext misses /report.tar.gz", () => {
  assertPathAgrees("/report.:ext", "/report.tar.gz");
  expect(pathMatcher("/report.:ext")("/report.tar.gz")).toBe("no");
});

test("an optional catch-all covers the root: /:path* matches /", () => {
  assertPathAgrees("/:path*", "/");
  expect(pathMatcher("/:path*")("/")).toBe("yes");
});

test("adjacent params, which Next.js refuses, are unknown", () => {
  expect(pathMatcher("/:id:id")("/ab")).toBe("unknown");
  expect(pathMatcher("/(a|b):id")("/ab")).toBe("unknown");
});

test("the exclusion form needs the leading slash", () => {
  assertPathAgrees("/((?!api).*)", "api");
  expect(pathMatcher("/((?!api).*)")("api")).toBe("no");
});

test("a path with a character Next.js treats specially is unknown", () => {
  for (const path of ["/team?x", "/team#x", "/a\nb"])
    expect(pathMatcher("/:id")(path), path).toBe("unknown");
});

/** As `getMiddlewareMatchers` widens a source with no `basePath` or `i18n`: data prefix, transport suffix. */
function nextWidened(source: string): RegExp | null {
  if (!source.startsWith("/")) return null;
  const suffix = source === "/" ? "(/?index|/?index\\.json|/?index\\.rsc)?" : "{(\\.json|\\.rsc)}?";

  return compileNext(`/:nextData(_next/data/[^/]{1,})?${source}${suffix}`);
}

const widenedRoute = gen.oneOf(
  routeGen,
  gen.constantFrom(
    "/[slug]",
    "/index",
    "/index.json",
    "/team.json",
    "/team/a.rsc",
    "/_next/data/[b]/team.json"
  )
);

const widenedConcrete = (route: string) => [
  ...sampleConcretePaths(route),
  ...(route === "/[slug]" ? ["/index", "/team"] : []),
];

propTest(
  "sourceCovers never says no where Next.js's widened matcher runs",
  property(gen.oneOf(matcherGen, gen.constant("/")), widenedRoute, (matcher, route) => {
    const cov = sourceCovers(matcher)(route);
    const oracle = nextWidened(matcher);

    if (cov !== "no" || oracle === null) return;

    for (const concrete of widenedConcrete(route))
      expect(oracle.test(concrete), `widened-miss:${matcher}:${route}:${concrete}`).toBe(false);
  })
);

test.each([
  ["/", "/[slug]"],
  ["/", "/index"],
  ["/team", "/team.json"],
  ["team", "/team"],
  ["x".repeat(4097), "/team"],
])("sourceCovers(%p) on %p is unknown, not no", (matcher, route) => {
  expect(sourceCovers(matcher)(route)).toBe("unknown");
});
