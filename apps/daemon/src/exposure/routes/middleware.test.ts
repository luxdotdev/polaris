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

const redirecting = (matcher: string) =>
  `export function middleware(request) { return Response.redirect("/login"); }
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
  expect(signIns(redirecting(matcher), routes)).toEqual(expected);
});

test.each([
  [
    "clerkMiddleware with no callback",
    `import { clerkMiddleware } from "@clerk/nextjs/server";
export default clerkMiddleware();`,
  ],
  ["auth exported as middleware", `export { auth as middleware } from "@/auth";`],
  [
    "protect in a helper, not the middleware",
    `import { clerkMiddleware } from "@clerk/nextjs/server";
export const guard = async (auth) => { await auth.protect(); };
export default clerkMiddleware();`,
  ],
  [
    "protect without await",
    `import { clerkMiddleware } from "@clerk/nextjs/server";
export default clerkMiddleware((auth) => { auth.protect(); });`,
  ],
  [
    "protect inside try",
    `import { clerkMiddleware } from "@clerk/nextjs/server";
export default clerkMiddleware(async (auth) => { try { await auth.protect(); } catch {} });`,
  ],
  [
    "protect under a condition it can't read",
    `import { clerkMiddleware } from "@clerk/nextjs/server";
export default clerkMiddleware(async (auth, req) => { if (req.headers.get("x-a")) await auth.protect(); });`,
  ],
  [
    "a redirect to somewhere other than sign-in",
    `export function middleware(req) { return Response.redirect("/oauth/start"); }`,
  ],
  [
    "a refusal behind an unread early return",
    `export function middleware(req) {
  if (req.nextUrl.pathname.startsWith("/team")) return;
  return Response.redirect("/login");
}`,
  ],
])("%s is unclear, never required", (_, middleware) => {
  expect(signIns(middleware, ["/team/[id]", "/team"])).toEqual(["unclear", "unclear"]);
});

test.each([
  [
    "Clerk's protect on its route list",
    `import { clerkMiddleware, createRouteMatcher } from "@clerk/nextjs/server";
const isProtected = createRouteMatcher(["/team(.*)"]);
export default clerkMiddleware(async (auth, req) => { if (isProtected(req)) await auth.protect(); });`,
  ],
  [
    "a session check that redirects",
    `export function middleware(request) {
  if (!request.cookies.get("session")) return NextResponse.redirect(new URL("/login", request.url));
}`,
  ],
  [
    "a 401 after a public early return",
    `import { createRouteMatcher } from "@clerk/nextjs/server";
const isPublic = createRouteMatcher(["/"]);
export const middleware = async (req) => {
  if (isPublic(req)) return;
  return new Response(null, { status: 401 });
};`,
  ],
  ["next-auth's middleware", `export { default } from "next-auth/middleware";`],
])("%s refuses anonymous requests", (_, middleware) => {
  expect(signIns(middleware, ["/team/[id]", "/team"])).toEqual(["required", "required"]);
});

test("a Clerk public list's escapes are read as the runtime reads them", () => {
  const middleware = `import { clerkMiddleware, createRouteMatcher } from "@clerk/nextjs/server";
const isPublic = createRouteMatcher(["/team/\\x31"]);
export default clerkMiddleware(async (auth, req) => { if (!isPublic(req)) await auth.protect(); });`;

  expect(signIns(middleware, ["/team/1", "/team/x31", "/team/[id]"])).toEqual([
    "public",
    "required",
    "unclear",
  ]);
});

test("the public list is the one negated, whatever it's called", () => {
  const middleware = `import { clerkMiddleware, createRouteMatcher } from "@clerk/nextjs/server";
const isPublicRoute = createRouteMatcher(["/account(.*)"]);
export default clerkMiddleware(async (auth, req) => { if (isPublicRoute(req)) await auth.protect(); });`;

  expect(signIns(middleware, ["/account", "/pricing"])).toEqual(["required", "public"]);
});
