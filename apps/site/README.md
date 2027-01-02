# @polaris/site

The marketing site at polaris.lux.dev: Next.js (App Router, Turbopack) on Vercel.

- **Design:** the Paper "Marketing site" page (S1 desktop dark, S2 light, S3 mobile) and DESIGN.md's Marketing site section. Colours are `@polaris/ui` tokens plus the site palette in `app/globals.css`; the site follows the system appearance.
- **Assets:** product shots, scenes, pixel icons and washes are imported straight from `design/assets/`, never copied or redrawn. `next.config.ts` sets the Turbopack and tracing roots to the monorepo so those imports resolve.
- **Skies:** the hero and closing CTA place the scene with `@polaris/ui`'s `--scene-place-*` variables, and `components/sky-motion.tsx` runs the app's scene motion (`@polaris/ui/scene-motion`) over the same art.
- **Routes:** `/` is static. `/download/mac`, `/download/windows` and the update feeds (`app/download`, `app/api`; Windows is in `app/api/update/README.md`) are built in ENG-259. `/api/daemon/<version>/<platform>` redirects a Host or Client to a Release's Daemon archive (`app/api/daemon/README.md`). Downloads also record a Vercel Analytics event (`lib/analytics`), after the response.
- **Platform:** the page renders the macOS download; on the client, `components/platform.ts` reads the User-Agent and Client hints and switches Windows visitors to the experimental Windows installer (x64 unless an ARM64 UA or hint says arm64), with the other arch and macOS linked under it. Phones keep the email form.

## Feedback intake (ENG-1674, ADR 0150)

`POST /api/feedback/v1` accepts strict UTF-8 JSON (`@polaris/feedback`, 32 KiB, 1–4,000 non-blank characters). [The admission contract](app/api/feedback/v1/README.md) defines the challenge, request-bound Account statements, proofs, hourly budgets and retention. `202 { id }` means R2 saved the record and Workflow accepted `feedbackIntake`, not that an issue exists. The Workflow receives only the ID; its four steps are `classify`, `dedupe`, `file` and `record`. Leave ingest off until triage is configured. A failed start returns `503` and may leave a `received` record; check it before replaying.

Diagnostics are uploaded first to `/api/feedback/v1/diagnostics/<bundleId>` (2 MiB maximum) and referenced from the Feedback only after `204`; missing or mismatched objects are omitted. Development builds use `/api/feedback/v1/dry-run`: validation and Account verification only, no R2 or Workflow writes.

Production activation and trust boundaries:

1. Use Vercel only (`VERCEL=1`), with a Firewall rate limit over the entire `/api/feedback/v1` prefix, including GET and dry runs. Never log bodies or headers in access logs or drains. Trust only Vercel's rightmost `x-vercel-forwarded-for` hop, not caller forwarding headers. Use shared, non-evicting `KV_REST_API_URL` / `KV_REST_API_TOKEN` (or `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN`) and a dedicated random `FEEDBACK_RATE_LIMIT_SECRET` (at least 32 characters). Budgets are listed in the admission contract. Redis failures fail closed; no local fallback.
2. Account statements are short-lived and bound to one request through `cnf.noiseKey`; they are not proof of device-key possession. Verify EdDSA, issuer and audience against `https://auth.polaris.lux.dev/api/auth/jwks` only. Preserve only the verified person ID, login, name and commit email. Never forward the JWT, IP, Noise key or an Installation ID. Anonymous senders have no identity fields. Treat all text and logs as untrusted and potentially sensitive; the Client is responsible for consent and scrubbing. The schema excludes undeclared fields, not identifiers a person types in free text.
3. Create a private bucket separate from Product Telemetry. Apply [the lifecycle rules](app/api/feedback/_lib/store/r2-lifecycle.json) to that bucket alone (replacing rules affects the whole bucket). Verify 180-day Feedback and `by-account` deletion index expiry and 30-day diagnostics expiry. Receipts are immutable; triage results live in `triage/v1/` sidecars with their own lifecycle rule. Set `FEEDBACK_R2_ACCOUNT_ID`, `FEEDBACK_R2_BUCKET`, and bucket-scoped Object Read & Write `FEEDBACK_R2_ACCESS_KEY_ID` / `FEEDBACK_R2_SECRET_ACCESS_KEY`. For Account deletion, enumerate `by-account/v1/<personId>/` and delete indexed records, their `triageKey` sidecars, referenced bundles and index entries. Conditional writes keep late Workflow retries from recreating deleted records. Copies already filed in Linear or sent in the team's weekly digest email are kept (ADR 0150 amendment, 2026-12-16).
4. Configure a Linear OAuth app named **Polaris Feedback** with [client credentials enabled](https://linear.app/developers/oauth-2-0-authentication), restricted to ENG. Set `FEEDBACK_LINEAR_CLIENT_ID` and `FEEDBACK_LINEAR_CLIENT_SECRET`. This grant acts as the app (`read,write` for search, creation and duplicate relations); each warm instance reuses its in-memory token until one minute before expiry or a 401. Enable ENG Triage and create the `Feedback` label. Assignable ENG and workspace labels are cached for five minutes. Only label/state metadata is fetched before the spam decision. An exact first-line `Crash Signature: <hex>` marker counts only on the Diagnostics cron's deterministic Linear issue. Follow Duplicate links to the ENG root; intake counts closed roots for 30 days. Feedback reports a signature as unverified and never writes the marker. Semantic matches require the `Feedback` or `Crash` label and a Jev score of at least 0.9.
5. Configure Vercel AI Gateway (deployment OIDC or server-only `AI_GATEWAY_API_KEY`). Verify `typesafe-ai/jev-1.14.0` and `meta/muse-ember-1.1` are available with both `zeroDataRetention` and `disallowPromptTraining`. Do not enable prompt logging or relax routing on errors. Test with isolated services first. A failed step after intake does not change the HTTP acceptance response; inspect Workflow runs before replaying. The Feedback UUID is reused for issue creation across retries.
6. Keep secrets server-only, isolate Preview storage and Redis, restrict Workflow run access, and set `FEEDBACK_INGEST_ENABLED=1` last. Workflow history holds IDs, a routing flag and filing metadata, not Feedback text, drafts or title slugs. Steps re-read the R2 record by ID. Missing configuration or provider failures return `503`; the API never echoes provider errors.

### Weekly Feedback digest (`GET /api/feedback/digest`)

Registered in `apps/site/vercel.json` at `0 14 * * 1` (Mondays 14:00 UTC: 09:00 EST, 10:00 EDT during daylight saving time, since Vercel `vercel.json` crons are UTC-only). Protected by `Authorization: Bearer $CRON_SECRET` (timing-safe check; unauthorized calls get `404`). Uses a 5-minute cutoff lag and persists a completion watermark plus still-`received` pending records in `digest/v1/state.json` (outside the lifecycle-expired prefixes) in the Feedback R2 bucket (`FEEDBACK_R2_*`), so consecutive runs never skip or duplicate Feedback across wall-clock drift or in-flight classification. Skips calling the model and sending email when nothing new is ready (while still advancing the watermark after persisting), otherwise asks Muse Ember 1.1 (`meta/muse-ember-1.1`) via Vercel AI Gateway (`zeroDataRetention: true`, `disallowPromptTraining: true`, authenticated by `AI_GATEWAY_API_KEY` or Vercel OIDC) to summarize the quoted Feedback data, sends one always-light react-email digest from `noreply@lux.dev` to `FEEDBACK_DIGEST_TO` through the existing SES OIDC configuration (`AWS_REGION`, `AWS_ROLE_ARN`, `POLARIS_EMAIL_CONFIGURATION_SET`), and then advances the watermark.

## Internal Product Telemetry dashboards

Production sign-in at `/telemetry/sign-in` needs `TELEMETRY_ADMIN_PERSON_IDS` (Account Server person
IDs), `TELEMETRY_ADMIN_SESSION_SECRET` (at least 32 random bytes), and the shared Upstash REST URL and
token (`KV_REST_API_URL` / `KV_REST_API_TOKEN` or `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN`).
On the Account Server, set `TELEMETRY_ADMIN_REDIRECT_URI=https://polaris.lux.dev/telemetry/sign-in/callback`.
Missing gate configuration keeps every `/telemetry` URL a 404 and logs a startup warning. Sign-in
limits use Vercel's source header or the actual socket peer (the reverse proxy's address if there
is one); caller-supplied forwarding headers aren't used. Starts and callbacks have no
deployment-wide limit, so strangers can't spend an admin's sign-in; only sessions issued to admins
share one. **Sign out all sessions** revokes every
site telemetry session, not anyone's Polaris Cloud sign-in; from a session past its 12 hours it only
clears that browser's cookie.

For local sign-in, run the site on `http://localhost:3000` and point `TELEMETRY_ACCOUNT_ISSUER` at a
local Account Server running with `NODE_ENV=development`. `TELEMETRY_DEV_ADMIN=1` instead skips
sign-in for local dashboard work; it has no effect in production.

`/telemetry/feedback` lists the newest 100 Feedback of the last 30 days (kind, area, Linear issue,
age) behind the same sign-in, and the weekly digest's button opens it; `/telemetry/feedback/<id>` is
one Feedback with its diagnostics bundle.

The same numbers, without Feedback, are at `/api/telemetry/mcp` for an MCP client such as Executor
([contract](app/api/telemetry/mcp/README.md), ADR 0171). It is on whenever the dashboards are, and
takes Polaris Cloud tokens once the Account Server has
`TELEMETRY_MCP_RESOURCE=https://polaris.lux.dev/api/telemetry/mcp`.

## Docs, and the site for agents and search

- **Docs:** `/docs` and `/docs/<slug>`. The table of contents is `components/docs/pages.ts`; each page is `content/docs/<slug>.mdx`, rendered with the components in `mdx-components.tsx`.
- **Markdown:** every docs page is also Markdown at `/docs/<slug>.md`, the docs home at `/docs.md` and the home page at `/index.md`. `/`, `/docs` and `/docs/<slug>` return the same Markdown when the request's `Accept` names `text/markdown`, and any missing page then gets a Markdown 404. `next.config.ts` rewrites these to the route handlers under `app/md/`.
- **How it's generated:** `lib/agents/mdx.ts` parses the MDX source at build time (remark with MDX and GFM) and prints Markdown: imports and `{…}` expressions go, `Ui`, `Kbd`, `Callout`, `Steps`, `Terms` and `Figure` become their Markdown equivalents, and any other component (the interactive diagrams) becomes a one-line note, or its `Figure` caption. New components need no change unless they hold text that should survive; `lib/agents/content.test.ts` fails if any page leaks raw JSX.
- **`/llms.txt` and `/llms-full.txt`** (llmstxt.org): what Polaris is, when to use it and every page's Markdown link; the full file is every page in reading order. Built from `pages.ts` and the MDX in `lib/agents/content.ts`.
- **MCP discovery:** the Docs MCP Server (`/docs/mcp`) has a server card at `/docs/mcp/server-card` (SEP-2127), listed in `/.well-known/ai-catalog.json` and the API catalog (`lib/agents/mcp-discovery.ts`). Bump `lib/docs-mcp/identity.ts` when the server changes.
- **Search:** `app/sitemap.ts` (home, docs, every page; `lastmod` from git, left out in a shallow clone), `app/robots.ts` (everyone allowed, AI crawlers named; `/api/`, `/download/` and `/md/` disallowed), canonical URLs, OpenGraph and Twitter cards from `lib/agents/metadata.ts`, and JSON-LD from `lib/agents/json-ld.ts`: SoftwareApplication, Organization and WebSite on the home page, TechArticle and BreadcrumbList on each docs page.

Check a deploy with `curl -H 'Accept: text/markdown' https://polaris.lux.dev/` (Markdown, `Vary: Accept`) and the same with `Accept: text/html` (HTML), then score it at is-agentic.com.

```sh
bun run --cwd apps/site dev     # http://localhost:3000
bun run --cwd apps/site build
```

`build` and `dev` first rebuild `@polaris/docs` through `prebuild` and `predev`, so the search bundle is generated from the current docs even on a clean checkout. Consumers import it as `@polaris/docs/bundle.json`.

**Vercel:** root directory `apps/site`, framework Next.js, build command `bun run build`, with "Include files outside the root directory" on (the default for monorepos), since the site reads `packages/ui` and `design/assets`.

## Product telemetry queries

Public `/stats` and the internal telemetry views use the server-only `TELEMETRY_AXIOM_QUERY_TOKEN` (a query token, separate from the ingest token) and `TELEMETRY_AXIOM_DATASET` (the Reports dataset). Grant the query token read access to both the Reports dataset and `telemetry-crashes`. Override the crash dataset with `TELEMETRY_AXIOM_CRASH_DATASET` if needed. For an Axiom edge deployment, set `AXIOM_QUERY_DOMAIN` to its host, for example `us-east-1.aws.edge.axiom.co`. Set `AXIOM_ORG_ID` if the query token requires it.

Public stats use labelled sample data only in development and tests without query credentials. In production, a missing or failing source leaves `/stats` without figures and its `/stats/data/` exports report `available: false`.

`next dev` writes the `AGENTS.md` here (Next's agent rules); keep it committed.
