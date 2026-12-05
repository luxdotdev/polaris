import { beforeAll, describe, expect, test } from "bun:test";
import type { ExposureService } from "@polaris/protocol";
import { Result } from "effect";
import { suiteTempDir } from "../../platform/tempDir.testing.ts";
import { loadAstGrep } from "../../rules/patterns/native.ts";
import { writeFixture } from "../fixtures.testing.ts";
import { environmentLookup } from "./environment.ts";
import { inProcessExtractor } from "./extractor.ts";
import { affectsScan, SCAN_LIMITS, scanCheckout, type ScanLimits } from "./index.ts";
import { owner } from "./services.ts";

const dirs = suiteTempDir("exposure-scan-");

let services: ReadonlyArray<ExposureService> = [];

let fixtureRoot = "";

const scanIn = async (root: string, environment?: string) => {
  const lookup = await environmentLookup(root, environment);

  if (Result.isFailure(lookup)) throw new Error(lookup.failure.message);

  return (
    await scanCheckout(root, lookup.success, SCAN_LIMITS, inProcessExtractor(await loadAstGrep()))
  ).services;
};

const scan = (files: Record<string, string>, environment?: string) => {
  const root = dirs();
  writeFixture(root, files);

  return scanIn(root, environment);
};

beforeAll(async () => {
  fixtureRoot = dirs();
  writeFixture(fixtureRoot);
  services = await scanIn(fixtureRoot);
});

const service = (id: string) => services.find((candidate) => candidate.id === id);

const route = (id: string, method: string, path: string) =>
  service(id)?.routes.find((candidate) => candidate.method === method && candidate.path === path);

describe("Services", () => {
  test("each deployed part is a Service; the workspace root and a library are not", () => {
    expect(services.map((found) => [found.id, found.kind, found.frameworks.join(",")])).toEqual([
      ["apps/api", "api", "express,docker"],
      ["apps/billing", "api", "effect"],
      ["apps/edge", "api", "hono"],
      ["apps/web", "web", "next"],
      ["workers/mailer", "worker", "docker"],
    ]);
  });

  test.each([
    ["apps/api", "http://localhost:4000", "inferred"],
    ["apps/web", "http://localhost:3001", "inferred"],
    ["apps/edge", "http://localhost:8787", "inferred"],
    ["apps/billing", "http://localhost:5050", "inferred"],
    ["workers/mailer", null, null],
  ])("with no environment, %s answers at %s", (id, origin, source) => {
    expect(service(id)?.origin ?? null).toBe(origin);
    expect<string | null>(service(id)?.originSource ?? null).toBe(source);
  });

  test.each([
    ["staging", "apps/api", "https://api.shop.example/v1", "environment"],
    ["staging", "apps/web", "http://localhost:3001", "inferred"],
    ["local", "apps/api", "http://localhost:4000", "inferred"],
  ])("in %s, %s answers at %s", async (environment, id, origin, source) => {
    const found = (await scanIn(fixtureRoot, environment)).find((candidate) => candidate.id === id);

    expect(found?.origin ?? null).toBe(origin);
    expect<string | null>(found?.originSource ?? null).toBe(source);
  });

  test("a Service's own env file sets its origin over the checkout's", async () => {
    const [found] = await scan(
      {
        "http-client.env.json": JSON.stringify({ dev: { "api.origin": "http://root.test" } }),
        "api/package.json": JSON.stringify({ name: "api", dependencies: { express: "5" } }),
        "api/http-client.env.json": JSON.stringify({ dev: { "api.origin": "http://near.test:9" } }),
      },
      "dev"
    );

    expect(found?.origin).toBe("http://near.test:9");
  });

  test("an environment the checkout doesn't define is refused with the env file's error", async () => {
    const lookup = await environmentLookup(fixtureRoot, "production");

    expect(Result.isFailure(lookup) && lookup.failure.code).toBe("E-INPUT");
  });

  test("a Dockerfile's EXPOSE gives the origin when nothing else does", async () => {
    const [found] = await scan({
      "api/package.json": JSON.stringify({ dependencies: { express: "5" } }),
      "api/Dockerfile": "FROM node\nEXPOSE 8080\n",
    });

    expect(found?.origin).toBe("http://localhost:8080");
  });

  test("a scan within its limits reports every Service complete", () => {
    expect(services.flatMap((found) => found.incomplete)).toEqual([]);
  });

  test("a Service with more source files than the limit says its routes may be missing", async () => {
    const root = dirs();
    writeFixture(root, {
      "api/package.json": JSON.stringify({ dependencies: { express: "5" } }),
      "api/a.ts": "export {};\n",
      "api/b.ts": "export {};\n",
      "api/c.ts": "export {};\n",
      "web/package.json": JSON.stringify({ dependencies: { express: "5" } }),
      "web/a.ts": "export {};\n",
    });
    const lookup = await environmentLookup(root, undefined);

    if (Result.isFailure(lookup)) throw new Error(lookup.failure.message);

    const scanned = await scanCheckout(
      root,
      lookup.success,
      { ...SCAN_LIMITS, files: 100, entries: 1_000, sources: 2 },
      inProcessExtractor(await loadAstGrep())
    );

    expect(scanned.listingTruncated).toBe(false);
    expect(scanned.services.map((found) => [found.id, found.incomplete])).toEqual([
      ["api", ["sources"]],
      ["web", []],
    ]);
  });

  test("a listing that stops early marks the snapshot and every Service", async () => {
    const lookup = await environmentLookup(fixtureRoot, undefined);

    if (Result.isFailure(lookup)) throw new Error(lookup.failure.message);

    const scanned = await scanCheckout(
      fixtureRoot,
      lookup.success,
      { ...SCAN_LIMITS, files: 12, entries: 1_000 },
      inProcessExtractor(await loadAstGrep())
    );

    expect(scanned.listingTruncated).toBe(true);
    expect(scanned.services.length).toBeGreaterThan(0);
    expect(scanned.services.every((found) => found.incomplete.includes("listing"))).toBe(true);
  });

  /** Two Express Services whose code is 1,000 bytes per file. */
  const kilobyteFiles = {
    "api/package.json": JSON.stringify({ dependencies: { express: "5" } }),
    "api/a.ts": `${"//".padEnd(999, "x")}\n`,
    "api/b.ts": `${"//".padEnd(999, "x")}\n`,
    "web/package.json": JSON.stringify({ dependencies: { express: "5" } }),
    "web/a.ts": `${"//".padEnd(999, "x")}\n`,
  };

  const scanWith = async (files: Record<string, string>, limits: Partial<ScanLimits>) => {
    const root = dirs();
    writeFixture(root, files);
    const lookup = await environmentLookup(root, undefined);

    if (Result.isFailure(lookup)) throw new Error(lookup.failure.message);

    return scanCheckout(
      root,
      lookup.success,
      { ...SCAN_LIMITS, ...limits },
      inProcessExtractor(await loadAstGrep())
    );
  };

  test.each<[string, number, ReadonlyArray<ReadonlyArray<string>>]>([
    [
      "one budget for all Services' code: what's left after api can't hold web's",
      1_500,
      [["bytes"], ["bytes"]],
    ],
    ["a budget that holds all the code", 3_000, [[], []]],
  ])("%s", async (_, sourceBytes, incomplete) => {
    const scanned = await scanWith(kilobyteFiles, { sourceBytes });

    expect(scanned.services.map((found): ReadonlyArray<string> => found.incomplete)).toEqual([
      ...incomplete,
    ]);
    expect(scanned.listingTruncated).toBe(false);
  });

  test("manifests past their byte budget aren't kept, and the scan says Services may be missing", async () => {
    const scanned = await scanWith(kilobyteFiles, { manifestBytes: 40, sourceBytes: 10 });

    expect(scanned.listingTruncated).toBe(true);
    expect(scanned.services.map((found) => [found.id, found.incomplete])).toEqual([
      ["api", ["bytes"]],
    ]);
  });

  test("Effect detection reads only Effect packages' code, within its own byte budget", async () => {
    const files = {
      "api/package.json": JSON.stringify({ dependencies: { effect: "4" } }),
      "api/a.ts": `${"//".padEnd(999, "x")}\n`,
      "api/b.ts": 'HttpApi.make("api");\n',
      "web/package.json": JSON.stringify({ dependencies: { express: "5" } }),
      "web/a.ts": `${"//".padEnd(999, "x")}\n`,
    };

    const within = await scanWith(files, { detectionBytes: 1_100 });
    const past = await scanWith(files, { detectionBytes: 500 });

    expect(within.services.map((found) => found.id)).toEqual(["api", "web"]);
    expect(within.listingTruncated).toBe(false);
    expect(past.services.map((found) => found.id)).toEqual(["web"]);
    expect(past.listingTruncated).toBe(true);
  });

  test("an origin past its length cap isn't kept, and the Service says so", async () => {
    const [found] = await scan(
      {
        "api/package.json": JSON.stringify({ name: "api", dependencies: { express: "5" } }),
        "http-client.env.json": JSON.stringify({
          dev: { "api.origin": `http://api.test/${"a".repeat(3_000)}` },
        }),
      },
      "dev"
    );

    expect(found?.origin).toBeNull();
    expect(found?.incomplete).toContain("bytes");
  });

  test("Services past the snapshot's size keep no routes, and say so", async () => {
    const files = {
      "api/package.json": JSON.stringify({ dependencies: { express: "5" } }),
      "api/server.ts": `import express from "express";\nconst app = express();\napp.get("/a", (req, res) => res.send("a"));\n`,
      "web/package.json": JSON.stringify({ dependencies: { express: "5" } }),
      "web/server.ts": `import express from "express";\nconst app = express();\napp.get("/b", (req, res) => res.send("b"));\n`,
    };

    const scanned = await scanWith(files, { snapshotChars: 700 });

    expect(
      scanned.services.map((found) => [found.id, found.routes.length, found.incomplete])
    ).toEqual([
      ["api", 1, []],
      ["web", 0, ["bytes"]],
    ]);
  });

  test("each file finds its Service by its parent folders, not by testing every Service", () => {
    const ids = new Set(Array.from({ length: 15_000 }, (_, at) => `packages/p${at}`));
    const started = performance.now();

    const owners = Array.from({ length: 15_000 }, (_, at) =>
      owner(ids, `packages/p${at}/src/deep/file.ts`)
    );

    expect(owners[14_999]).toBe("packages/p14999");
    expect(owner(new Set(["."]), "a/b.ts")).toBe(".");
    expect(owner(ids, "elsewhere/x.ts")).toBeUndefined();
    expect(performance.now() - started).toBeLessThan(500);
  });

  test("an Effect package is a Service only when it builds an HttpApi", async () => {
    const found = await scan({
      "lib/package.json": JSON.stringify({ dependencies: { effect: "4" } }),
      "lib/src/index.ts": "export const one = Effect.succeed(1);\n",
    });

    expect(found).toEqual([]);
  });
});

describe("routes and sign-in", () => {
  test.each([
    // Express: middleware order, a router from another file, a guard passed inline.
    ["apps/api", "GET", "/health", "public", "apps/api/src/server.ts:8"],
    ["apps/api", "GET", "/catalog", "unclear", "apps/api/src/server.ts:15"],
    ["apps/api", "GET", "/orders", "unclear", "apps/api/src/routes/orders.ts:5"],
    ["apps/api", "POST", "/orders/:id/refund", "unclear", "apps/api/src/routes/orders.ts:9"],
    ["apps/api", "GET", "/me", "unclear", "apps/api/src/server.ts:13"],
    // Hono: a scoped bearerAuth, a sub-app mounted with route().
    ["apps/edge", "GET", "/", "public", "apps/edge/src/index.ts:8"],
    ["apps/edge", "GET", "/admin/stats", "unclear", "apps/edge/src/index.ts:9"],
    ["apps/edge", "GET", "/users/:id", "unclear", "apps/edge/src/users.ts:5"],
    // Next.js: route groups drop out of the path; middleware's matcher; auth() in the handler.
    ["apps/web", "GET", "/", "public", "apps/web/app/page.tsx:1"],
    [
      "apps/web",
      "GET",
      "/dashboard/[team]",
      "required",
      "apps/web/app/(app)/dashboard/[team]/page.tsx:1",
    ],
    ["apps/web", "GET", "/api/orders", "unclear", "apps/web/app/api/orders/route.ts:3"],
    ["apps/web", "POST", "/api/orders", "public", "apps/web/app/api/orders/route.ts:9"],
    ["apps/web", "*", "/api/legacy", "public", "apps/web/pages/api/legacy.ts:1"],
    // Effect HttpApi: group middleware covers only endpoints added before it; prefixes nest.
    ["apps/billing", "GET", "/v2/invoices/:id", "unclear", "apps/billing/src/main.ts:6"],
    ["apps/billing", "POST", "/v2/invoices/:id/pay", "unclear", "apps/billing/src/api.ts:11"],
    ["apps/billing", "GET", "/v2/invoices/plans", "public", "apps/billing/src/main.ts:7"],
  ])("%s %s %s is %s, handled at %s", (id, method, path, signIn, handler) => {
    const found = route(id, method, path);

    expect<string | undefined>(found?.signIn).toBe(signIn);
    expect(found === undefined ? undefined : `${found.handler.file}:${found.handler.line}`).toBe(
      handler
    );
  });

  test("each route says which guard it found, and where", () => {
    expect(route("apps/edge", "GET", "/admin/stats")?.reason).toBe(
      "bearerAuth (apps/edge/src/index.ts:7) looks like a sign-in guard by its name; Polaris doesn't read what it enforces"
    );
    expect(route("apps/web", "GET", "/dashboard/[team]")?.reason).toContain("middleware.ts");
  });

  test("a guard's name and a handler's own checks are hints, never proof of sign-in", async () => {
    const [api, web] = await scan({
      "api/package.json": JSON.stringify({ dependencies: { express: "5" } }),
      "api/server.ts": `import express from "express";
const app = express();
app.get("/me", requireAuth, (req, res) => res.json(req.user));
app.listen(3000);
`,
      "web/package.json": JSON.stringify({ dependencies: { next: "16" } }),
      "web/app/api/me/route.ts": `import { getServerSession } from "next-auth";
export async function GET() {
  const session = await getServerSession();
  return Response.json({ session, code: 401 });
}
`,
    });

    expect(api?.routes.map((found) => [found.path, found.signIn])).toEqual([["/me", "unclear"]]);
    expect(web?.routes.map((found) => [found.path, found.signIn])).toEqual([
      ["/api/me", "unclear"],
    ]);
  });

  test("Express settings reads and unmounted helpers aren't routes", () => {
    expect(service("apps/api")?.routes.map((found) => `${found.method} ${found.path}`)).toEqual([
      "GET /catalog",
      "GET /health",
      "GET /me",
      "GET /orders",
      "POST /orders/:id/refund",
    ]);
  });

  test("Hono basePath and Clerk's protected-route matcher", async () => {
    const [edge, web] = await scan({
      "edge/package.json": JSON.stringify({ dependencies: { hono: "4" } }),
      "edge/index.ts": `import { Hono } from "hono";
const app = new Hono().basePath("/api");
app.get("/ping", (c) => c.text("pong"));
export default app;
`,
      "web/package.json": JSON.stringify({ dependencies: { next: "16" } }),
      "web/src/middleware.ts": `import { clerkMiddleware, createRouteMatcher } from "@clerk/nextjs/server";
const isProtectedRoute = createRouteMatcher(["/account(.*)"]);
export default clerkMiddleware(async (auth, req) => {
  if (isProtectedRoute(req)) await auth.protect();
});
`,
      "web/src/app/account/page.tsx": "export default function Account() {}\n",
      "web/src/app/pricing/page.tsx": "export default function Pricing() {}\n",
    });

    expect(edge?.routes.map((found) => found.path)).toEqual(["/api/ping"]);
    expect(web?.routes.map((found) => [found.path, found.signIn])).toEqual([
      ["/account", "required"],
      ["/pricing", "unclear"],
    ]);
  });

  /** Clerk's middleware protecting every route it runs on. */
  const PROTECT = `import { clerkMiddleware } from "@clerk/nextjs/server";
export default clerkMiddleware(async (auth) => { await auth.protect(); });`;

  /** A Next.js app with this middleware and pages under `app/`. */
  const nextApp = (middleware: string, pages: ReadonlyArray<string>) =>
    scan({
      "package.json": JSON.stringify({ dependencies: { next: "16" } }),
      "middleware.ts": middleware,
      ...Object.fromEntries(
        pages.map((page) => [`app${page}/page.tsx`, "export default function Page() {}\n"])
      ),
    });

  const signIns = (services: ReadonlyArray<ExposureService>) =>
    services[0]?.routes.map((found) => [found.path, found.signIn]);

  test("a conditional matcher never makes a route required, and a condition's value isn't a path", async () => {
    const services = await nextApp(
      `${PROTECT}
export const config = {
  matcher: [
    { source: "/admin/:path*", has: [{ type: "header", key: "x-protected" }] },
    { source: "/billing/:path*", missing: [{ type: "header", key: "x-skip", value: "/public" }] },
  ],
};
`,
      ["/admin", "/billing", "/public"]
    );

    expect(signIns(services)).toEqual([
      ["/admin", "unclear"],
      ["/billing", "unclear"],
      ["/public", "public"],
    ]);
  });

  test("optional, typed and grouped parameters cover the paths path-to-regexp gives them", async () => {
    const services = await nextApp(
      `${PROTECT}
export const config = { matcher: ["/team/:id?", "/report/:id(\\\\d+)", "/(admin|staff)/:path*"] };
`,
      ["/team", "/report/1", "/admin", "/staff/users", "/guest"]
    );

    expect(signIns(services)).toEqual([
      ["/admin", "required"],
      ["/guest", "public"],
      ["/report/1", "required"],
      ["/staff/users", "required"],
      ["/team", "required"],
    ]);
  });

  test.each([
    [["/blog/:slug?"], "required"],
    [["/blog/:slug?", "/docs/:page{-:part}?"], "unclear"],
  ])(
    "Clerk's public list %j: a page it lists is unclear, the rest %s",
    async (publicPaths, rest) => {
      const services = await nextApp(
        `import { clerkMiddleware, createRouteMatcher } from "@clerk/nextjs/server";
const isPublicRoute = createRouteMatcher(${JSON.stringify(publicPaths)});
export default clerkMiddleware(async (auth, req) => {
  if (!isPublicRoute(req)) await auth.protect();
});
`,
        ["/blog", "/settings"]
      );

      expect(signIns(services)).toEqual([
        ["/blog", "unclear"],
        ["/settings", rest],
      ]);
    }
  );
});

test.each([
  "D:\\repo\\http-client.env.json",
  "D:\\repo\\http-client.private.env.json",
  "D:\\repo\\package.json",
  "D:\\repo\\Dockerfile",
  "/repo/http-client.env.json",
])("a change to %s, as a watcher reports it, rescans", (path) => {
  expect(affectsScan(path)).toBe(true);
});

test("a change to a file no scan reads doesn't rescan, on either separator", () => {
  expect(affectsScan("D:\\repo\\README.md")).toBe(false);
  expect(affectsScan("/repo/README.md")).toBe(false);
});
