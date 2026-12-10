# @polaris/site

The marketing site at polaris.lux.dev: Next.js (App Router, Turbopack) on Vercel.

- **Design:** the Paper "Marketing site" page (S1 desktop dark, S2 light, S3 mobile) and DESIGN.md's Marketing site section. Colours are `@polaris/ui` tokens plus the site palette in `app/globals.css`; the site follows the system appearance.
- **Assets:** product shots, scenes, pixel icons and washes are imported straight from `design/assets/`, never copied or redrawn. `next.config.ts` sets the Turbopack and tracing roots to the monorepo so those imports resolve.
- **Skies:** the hero and closing CTA place the scene with `@polaris/ui`'s `--scene-place-*` variables, and `components/sky-motion.tsx` runs the app's scene motion (`@polaris/ui/scene-motion`) over the same art.
- **Routes:** `/` is static. `/download/mac`, `/download/windows` and the update feeds (`app/download`, `app/api`; Windows is in `app/api/update/README.md`) are built in ENG-259. `/api/daemon/<version>/<platform>` redirects a Host or Client to a Release's Daemon archive (`app/api/daemon/README.md`). Downloads also record a Vercel Analytics event (`lib/analytics`), after the response.
- **Platform:** the page renders the macOS download; on the client, `components/platform.ts` reads the User-Agent and Client hints and switches Windows visitors to the experimental Windows installer (x64 unless an ARM64 UA or hint says arm64), with the other arch and macOS linked under it. Phones keep the email form.

## Internal Product Telemetry dashboards

Production sign-in at `/telemetry/sign-in` needs `TELEMETRY_ADMIN_PERSON_IDS` (Account Server person
IDs), `TELEMETRY_ADMIN_SESSION_SECRET` (at least 32 random bytes), and the shared Upstash REST URL and
token (`KV_REST_API_URL` / `KV_REST_API_TOKEN` or `UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN`).
On the Account Server, set `TELEMETRY_ADMIN_REDIRECT_URI=https://polaris.lux.dev/telemetry/sign-in/callback`.
Missing gate configuration keeps every `/telemetry` URL a 404 and logs a startup warning. Sign-in
limits use Vercel's source header or the actual socket peer (the reverse proxy's address if there
is one); caller-supplied forwarding headers aren't used. **Sign out all sessions** revokes every
site telemetry session, not anyone's Polaris Cloud sign-in.

For local sign-in, run the site on `http://localhost:3000` and point `TELEMETRY_ACCOUNT_ISSUER` at a
local Account Server running with `NODE_ENV=development`. `TELEMETRY_DEV_ADMIN=1` instead skips
sign-in for local dashboard work; it has no effect in production.

## Docs, and the site for agents and search

- **Docs:** `/docs` and `/docs/<slug>`. The table of contents is `components/docs/pages.ts`; each page is `content/docs/<slug>.mdx`, rendered with the components in `mdx-components.tsx`.
- **Markdown:** every docs page is also Markdown at `/docs/<slug>.md`, the docs home at `/docs.md` and the home page at `/index.md`. `/`, `/docs` and `/docs/<slug>` return the same Markdown when the request's `Accept` names `text/markdown`, and any missing page then gets a Markdown 404. `next.config.ts` rewrites these to the route handlers under `app/md/`.
- **How it's generated:** `lib/agents/mdx.ts` parses the MDX source at build time (remark with MDX and GFM) and prints Markdown: imports and `{…}` expressions go, `Ui`, `Kbd`, `Callout`, `Steps`, `Terms` and `Figure` become their Markdown equivalents, and any other component (the interactive diagrams) becomes a one-line note, or its `Figure` caption. New components need no change unless they hold text that should survive; `lib/agents/content.test.ts` fails if any page leaks raw JSX.
- **`/llms.txt` and `/llms-full.txt`** (llmstxt.org): what Polaris is, when to use it and every page's Markdown link; the full file is every page in reading order. Built from `pages.ts` and the MDX in `lib/agents/content.ts`.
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
