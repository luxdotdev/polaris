/**
 * A monorepo checkout with one Service per framework, written as text so the repo's typecheck
 * never compiles it: Express, Hono, Next.js, Effect HttpApi, a Docker worker and a library.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const pkg = (
  name: string,
  dependencies: Record<string, string>,
  scripts: Record<string, string> = {}
) => JSON.stringify({ name, dependencies, scripts }, null, 2);

export const FIXTURE_FILES = {
  "package.json": JSON.stringify({
    name: "shop",
    private: true,
    workspaces: ["apps/*", "packages/*", "workers/*"],
  }),
  // Requests' environments: staging sets the api Service's origin; local leaves it inferred.
  "http-client.env.json": JSON.stringify({
    local: { host: "localhost" },
    staging: { "api.origin": "https://api.shop.example/v1/" },
  }),

  // Express: an app-wide guard after /health, and a router mounted from another file.
  "apps/api/package.json": pkg(
    "@shop/api",
    { express: "5.1.0" },
    { dev: "tsx watch src/server.ts" }
  ),
  "apps/api/Dockerfile": 'FROM node:24\nCOPY . .\nEXPOSE 4000\nCMD ["node", "dist/server.js"]\n',
  "apps/api/src/server.ts": `import express from "express";
import { requireAuth, optionalUser } from "./auth";
import orders from "./routes/orders";

const app = express();
app.use(express.json());

app.get("/health", (req, res) => res.send("ok"));
app.get("/catalog", optionalUser, listCatalog);

app.use("/orders", orders);
app.use(requireAuth);
app.get("/me", (req, res) => res.json(req.user));

function listCatalog(req, res) {
  res.json([]);
}

app.listen(4000);
`,
  "apps/api/src/routes/orders.ts": `import { Router } from "express";

const router = Router();

router.get("/", (req, res) => {
  if (!req.user) return res.status(401).end();
  res.json([]);
});
router.post("/:id/refund", requireAdmin, refund);

export default router;
`,
  "apps/api/src/auth.ts":
    "export const requireAuth = () => {};\nexport const optionalUser = () => {};\n",

  // Hono: bearerAuth on /admin/*, a sub-app mounted with route().
  "apps/edge/package.json": pkg("edge", { hono: "4.9.0" }, { dev: "wrangler dev --port 8787" }),
  "apps/edge/src/index.ts": `import { Hono } from "hono";
import { bearerAuth } from "hono/bearer-auth";
import users from "./users";

const app = new Hono();

app.use("/admin/*", bearerAuth({ token: "x" }));
app.get("/", (c) => c.text("hi"));
app.get("/admin/stats", (c) => c.json({}));
app.route("/users", users);

export default app;
`,
  "apps/edge/src/users.ts": `import { Hono } from "hono";

const users = new Hono();

users.get("/:id", (c) => {
  const session = c.get("session");
  return c.json({ id: c.req.param("id"), session });
});

export default users;
`,

  // Next.js: middleware guards /dashboard, an API route checks auth() itself.
  "apps/web/package.json": pkg(
    "web",
    { next: "16.0.0", react: "19.2.0" },
    { dev: "next dev -p 3001" }
  ),
  "apps/web/middleware.ts": `import { NextResponse } from "next/server";

export function middleware(request) {
  if (!request.cookies.get("session")) return NextResponse.redirect(new URL("/login", request.url));
}

export const config = {
  matcher: ["/dashboard/:path*"],
};
`,
  "apps/web/app/page.tsx": "export default function Home() {\n  return <main />;\n}\n",
  "apps/web/app/(app)/dashboard/[team]/page.tsx":
    "export default function Team() {\n  return <main />;\n}\n",
  "apps/web/app/api/health/route.ts":
    "export function GET() {\n  return Response.json({ ok: true });\n}\n",
  "apps/web/app/api/orders/route.ts": `import { auth } from "@/auth";

export async function GET() {
  const session = await auth();
  if (!session) return new Response(null, { status: 401 });
  return Response.json([]);
}

export async function POST() {
  return Response.json({});
}
`,
  "apps/web/pages/api/legacy.ts":
    "export default function handler(req, res) {\n  res.json({});\n}\n",

  // Effect HttpApi: group middleware applies only to endpoints added before it.
  "apps/billing/package.json": pkg("billing", { effect: "4.0.0", "@effect/platform-bun": "4.0.0" }),
  "apps/billing/src/api.ts": `import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiMiddleware, HttpApiSecurity } from "effect/http-api";

export class Session extends HttpApiMiddleware.Service<Session>()("Session", {
  security: { bearer: HttpApiSecurity.bearer },
}) {}

const getInvoice = HttpApiEndpoint.get("getInvoice", "/:id");

export const Invoices = HttpApiGroup.make("invoices")
  .add(getInvoice)
  .add(HttpApiEndpoint.post("payInvoice", "/:id/pay"))
  .middleware(Session)
  .add(HttpApiEndpoint.get("listPlans", "/plans"))
  .prefix("/invoices");

export const Api = HttpApi.make("billing").add(Invoices).prefix("/v2");
`,
  "apps/billing/src/main.ts": `import { HttpApiBuilder } from "effect/http-api";
import { Api } from "./api";

const InvoicesLive = HttpApiBuilder.group(Api, "invoices", (handlers) =>
  handlers
    .handle("getInvoice", () => Effect.succeed({}))
    .handle("listPlans", () => Effect.succeed([]))
);

BunHttpServer.layer({ port: 5050 });
`,

  // A Docker worker with no framework, and a library that isn't deployed.
  "workers/mailer/Dockerfile": 'FROM node:24\nCOPY . .\nCMD ["node", "index.js"]\n',
  "workers/mailer/index.js": "console.log('mailing');\n",
  "packages/ui/package.json": pkg("@shop/ui", { react: "19.2.0" }),
  "packages/ui/src/index.tsx": "export const Button = () => null;\n",
  "node_modules/express/package.json": pkg("express", {}),
} satisfies Readonly<Record<string, string>>;

export const writeFixture = (
  root: string,
  files: Readonly<Record<string, string>> = FIXTURE_FILES
) => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
};
