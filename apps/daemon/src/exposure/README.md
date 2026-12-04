# Exposure

What anyone can reach without signing in, per Service of an Agent Session's checkout (CONTEXT.md: Exposure, Service; ENG-1091). The protocol is `packages/protocol/src/exposure.ts` (capability `exposure`): `exposure.watch` streams an `ExposureSnapshot`, `exposure.probe` probes one Service. Agents read the same feed, and probe, with the MCP tool `exposure` (`tool.ts`, over `agent.ts`).

## Services (`scan/`)

`walk.ts` lists the checkout breadth-first (at most 30,000 files), skipping `node_modules`, build output and VCS folders. `services.ts` makes a Service of each `package.json` whose dependencies hold `next`, `hono`, `express`, `fastify`, `koa` or `@nestjs/core`, or `effect`/`@effect/platform` when a source file under it builds an HttpApi; a Dockerfile joins the package beside it, or is a Service of its own (`worker` unless it `EXPOSE`s a port). A Service's id is its folder; its source files are those under it and under no deeper Service.

`origin.ts`: a Service's origin is `.polaris/services.json`'s `{ "services": { "<id>": { "origin": "https://…" } } }` (`configured`), else `http://localhost:<port>` from its scripts (`-p`, `--port`, `PORT=`), its code (`.listen(n)`, `port: n`), its Dockerfile's `EXPOSE`, or Next.js's 3000 (`inferred`).

## Routes (`routes/`)

Parsed with ast-grep (`rules/patterns/native.ts`). Each route has its method, path as written, handler `file:line`, and `signIn` with the `reason`:

- `chain.ts`, Express and Hono: `app.METHOD(path, ...middleware, handler)`, `use([path,] middleware)` for the routes registered after it on that router and under its path, routers mounted with `use` or Hono's `route` (also from relative imports), `basePath`.
- `next.ts`, Next.js: App Router `route` exports and `page`s (route groups and slots drop out of the path), Pages Router pages and `api/`; `middleware` or `proxy` guards the paths its `config.matcher` and Clerk's `createRouteMatcher` lists cover, when it redirects, answers 401/403 or calls an auth library.
- `effect.ts`, Effect HttpApi: `HttpApiEndpoint.METHOD(name, path)` with the `.prefix` and `.middleware` links of its endpoint, group and API chains, each applying only to what was added before it; the handler is `handlers.handle(name, …)`. Middleware declared with a `security` scheme guards.
- `auth.ts` decides: a guard name (`requireAuth`, `bearerAuth`, `passport.authenticate`, `withAuth`, `requireAdmin`…) is `required`, a lenient one (`optionalUser`, `maybeAuth`) `unclear`; a handler that reads a session and refuses without it (401/403, a redirect to sign-in, `protect()`) is `required`, one that only reads it `unclear`; else `public`.

Known gaps: routes in workspace packages a Service imports by name, Effect groups added to an API in another file, Fastify/Koa/Nest routes (detected as Services, no routes yet).

## Probe (`probe.ts`)

One unauthenticated GET per read route (`GET`, `HEAD`, `*`; at most 50, 4 at a time, 5 s each, 40 s in all) at the Service's origin, path parameters filled with `1`, sent through `RequestSends` so each is in the Send Log with its root Span. Writes are never probed. 2xx is `open`; 401, 403 or a redirect to a sign-in page `sign-in`; 404/405 `not-found`; no answer `unreachable`.

The Origin Approval is never bypassed (ADR 0098): an agent's probe (`exposure` with `probe: true`) is an agent Send, so the gate holds a Remote Origin on an Origin Approval card and the tool waits for the answer, then probes with the grant. The view's probe is the user's, which the gate never sees, so `layer.ts` sends it only to a Local Origin or one with a remembered Origin Approval; otherwise every route reads `awaiting-approval` and nothing is sent. Probe results live in memory per checkout and Service, and `exposure.watch` re-sends after a probe or after a scanned file changes (through `FileSearch`'s tree watch, no polling).
