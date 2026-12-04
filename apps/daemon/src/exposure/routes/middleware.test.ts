import { expect, test } from "bun:test";
import { loadAstGrep } from "../../rules/patterns/native.ts";
import { middlewareGuard, middlewareOf } from "./middleware.ts";

const napi = await loadAstGrep();

/** Each route's sign-in as this middleware alone has it: `public` where it adds no guard. */
const signIns = (middleware: string, routes: ReadonlyArray<string>): ReadonlyArray<string> => {
  const found = middlewareOf(napi, ".", [{ path: "middleware.ts", text: middleware }]);

  return routes.map((route) =>
    found === undefined ? "public" : (middlewareGuard(found, route)?.signIn ?? "public")
  );
};

const CLERK = `import { clerkMiddleware, createRouteMatcher } from "@clerk/nextjs/server";`;

const protecting = (matcher: string) => `${CLERK}
export default clerkMiddleware(async (auth) => { await auth.protect(); });
export const config = { matcher: [${JSON.stringify(matcher)}] };`;

test.each([
  // One value of a dynamic segment proves nothing about the others.
  ["/team/1", ["/team/1", "/team/[id]", "/team/alice"], ["required", "unclear", "public"]],
  ["/team/:id", ["/team/[id]", "/team/alice"], ["required", "required"]],
  ["/team/:id(\\d+)", ["/team/[id]", "/team/42", "/team/alice"], ["unclear", "required", "public"]],
  ["/team/:id", ["/team/[...slug]", "/team/[[...slug]]"], ["unclear", "unclear"]],
  [
    "/team/:path*",
    ["/team/[...slug]", "/team/[[...slug]]", "/blog/[slug]"],
    ["required", "required", "public"],
  ],
])("matcher %s covers a route pattern only for all its values", (matcher, routes, expected) => {
  expect(signIns(protecting(matcher), routes)).toEqual(expected);
});

test.each([
  ["clerkMiddleware with no callback", `${CLERK}\nexport default clerkMiddleware();`],
  ["auth exported as middleware", `export { auth as middleware } from "@/auth";`],
  [
    "protect in a helper, not the middleware",
    `${CLERK}
export const guard = async (auth) => { await auth.protect(); };
export default clerkMiddleware();`,
  ],
  [
    "protect without await",
    `${CLERK}\nexport default clerkMiddleware((auth) => { auth.protect(); });`,
  ],
  [
    "protect inside try",
    `${CLERK}\nexport default clerkMiddleware(async (auth) => { try { await auth.protect(); } catch {} });`,
  ],
  [
    "protect after an early return",
    `${CLERK}\nexport default clerkMiddleware(async (auth, req) => { if (req.nextUrl.pathname === "/") return; await auth.protect(); });`,
  ],
  [
    "protect under a condition other than a route list",
    `${CLERK}\nexport default clerkMiddleware(async (auth, req) => { if (req.headers.get("x-a")) await auth.protect(); });`,
  ],
  [
    "a clerkMiddleware not imported from Clerk",
    `const clerkMiddleware = (f) => f;\nexport default clerkMiddleware(async (auth) => { await auth.protect(); });`,
  ],
  [
    "a commented-out next-auth re-export",
    `// export { default } from "next-auth/middleware";\nexport function middleware() {}`,
  ],
  ["a re-export from another module", `export { default } from "next-auth/middleware-helpers";`],
  [
    "a session check that's a double negation",
    `export function middleware(req) { const session = req.cookies.get("s"); if (!!session) return new Response(null, { status: 401 }); }`,
  ],
  [
    "a 401 in a JSON payload, which is HTTP 200",
    `export function middleware(req) { if (!req.cookies.get("session")) return Response.json({ status: 401 }); }`,
  ],
  [
    "a session cookie's mere presence",
    `export function middleware(req) { if (!req.cookies.get("session")) return NextResponse.redirect(new URL("/login", req.url)); }`,
  ],
  [
    "a middleware whose name suggests auth",
    `export function middleware(req) { return requireAuth(req); }`,
  ],
])("%s is unclear, never required", (_, middleware) => {
  expect(signIns(middleware, ["/team/[id]", "/team"])).toEqual(["unclear", "unclear"]);
});

test.each([
  [
    "Clerk's protect on a literal route list",
    `${CLERK}
const isProtected = createRouteMatcher(["/team(.*)"]);
export default clerkMiddleware(async (auth, req) => { if (isProtected(req)) await auth.protect(); });`,
  ],
  [
    "Clerk's protect, unconditional, as an exported const",
    `${CLERK}\nexport const middleware = clerkMiddleware(async (auth) => { await auth.protect(); });`,
  ],
  ["next-auth's middleware re-exported", `export { default } from "next-auth/middleware";`],
])("%s refuses anonymous requests", (_, middleware) => {
  expect(signIns(middleware, ["/team/[id]", "/team"])).toEqual(["required", "required"]);
});

test("a route list with anything but string literals is unclear", () => {
  const middleware = `${CLERK}
const isProtected = createRouteMatcher(["/team(.*)", \`/\${prefix}\`]);
export default clerkMiddleware(async (auth, req) => { if (isProtected(req)) await auth.protect(); });`;

  expect(signIns(middleware, ["/team", "/billing"])).toEqual(["required", "unclear"]);
});

test("a Clerk public list's escapes are read as the runtime reads them", () => {
  const middleware = `${CLERK}
const isPublic = createRouteMatcher(["/team/\\x31"]);
export default clerkMiddleware(async (auth, req) => { if (!isPublic(req)) await auth.protect(); });`;

  expect(signIns(middleware, ["/team/1", "/team/x31", "/team/[id]"])).toEqual([
    "unclear",
    "required",
    "unclear",
  ]);
});

test("the public list is the one negated, whatever it's called", () => {
  const middleware = `${CLERK}
const isPublicRoute = createRouteMatcher(["/account(.*)"]);
export default clerkMiddleware(async (auth, req) => { if (isPublicRoute(req)) await auth.protect(); });`;

  expect(signIns(middleware, ["/account", "/pricing"])).toEqual(["required", "unclear"]);
});

test("a large middleware with an unclosed redirect call is read in linear time", () => {
  const middleware = `export function middleware(req) { ${"redirect(".repeat(48_000)} }`;
  const started = performance.now();

  expect(signIns(middleware, ["/team"])).toEqual(["unclear"]);
  expect(performance.now() - started).toBeLessThan(5_000);
});
