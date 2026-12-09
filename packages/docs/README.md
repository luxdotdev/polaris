# @polaris/docs

The Polaris docs as data (ENG-1116): the table of contents, the MDX→Markdown converter, sections, and a BM25 search index, bundled into `docs-bundle.json`. The site serves `/docs/<slug>.md`, `llms.txt` and `llms-full.txt` from the same converter; the Docs MCP Server and the Daemon read the bundle.

## Exports

| Export | Runs in | What |
|---|---|---|
| `@polaris/docs` | Daemon, browser | `loadBundle(text)`, `search(bundle, query, { limit })` (ranked sections with `score`), `page(bundle, slug)`, `slugify`, `tokenize`. No remark, no Node APIs. |
| `@polaris/docs/tool` | anywhere | `DocsInput`, `answerDocs(bundle, input, {version?, origin?})`, `docsDescription`, `docsAnnotations`: shared tool contract, top 5 sections or a page, capped at 8,000 characters, with actionable errors. |
| `@polaris/docs/bundle.json` | Daemon, browser | Generated bundle data; run the package build before importing. The site builds it in `prebuild` and `predev`. |
| `@polaris/docs/pages` | anywhere | `docGroups`, `docPages`, `findDoc`: the one table of contents (`apps/site/components/docs/pages.ts` re-exports it). |
| `@polaris/docs/markdown` | Node, Bun | `mdxToMarkdown`, `pageMarkdown` (a page as served at `.md`), `sectionSpans`. |
| `@polaris/docs/build` | Node, Bun | `buildBundle(options)`: reads `apps/site/content/docs/*.mdx`. |

## The bundle

`bun run --cwd packages/docs build` verifies that `apps/site/content/docs/product-telemetry.mdx`'s every-metric table matches `metricsTable()` from `@polaris/telemetry` (regenerate with `bun run --cwd packages/docs telemetry-table`, or check with `--check`), then writes `dist/docs-bundle.json` and prints its size (see the build's output for the current size):

- `version` (`POLARIS_VERSION`, else `apps/desktop/package.json`) and `commit` (`VERCEL_GIT_COMMIT_SHA`, `GITHUB_SHA`, else `git rev-parse HEAD`).
- `pages`: slug, title, description, group, keywords, URL and the page's Markdown.
- `sections`: the page split at h2 and h3; `anchor` is the site's heading id (`slugify`), `""` for the text before the first h2. A section is `start`..`end` of its page's Markdown.
- `index`: per field, each section's length in tokens, and per term flat `[section, field, tf]` triples.
- `synonyms`: stemmed phrase to stemmed expansions.

## Search

BM25F over six fields per section: page title (2), section heading (5), page keywords (1), page description (0.5), section body (1) and the section's written questions (see below), with `k1` 2. Tokens are lowercased, split on anything but letters and digits, stop words and one-letter words dropped, and Porter-stemmed (`porter.ts`). A query's runs of one to three words also search their synonyms: CONTEXT.md's _Avoid_ words mapped to the glossary term (skipping words the docs already use in over 3% of sections), plus a few everyday words such as phone and laptop (`synonyms.ts`). The table is built into the bundle.

## Section questions

`questions/<slug>.json` holds, for each section of a page (keyed by anchor, `""` for the opening text), 4–8 questions a user would type when that section is the answer, and a hash of the section text they were written from. They are indexed as the `questions` field, which bridges users' everyday words and the docs' own terms ("dark mode" for Appearance). An agent writes them from the section alone; nobody tunes them against the benchmark.

`src/section-questions.test.ts` fails when a section's text changed since its questions were written, or a section has none, and lists those sections. To regenerate after a docs edit:

1. `bun run --cwd packages/docs questions prepare /tmp/docs-questions` writes one file per page with stale sections, `prompt.md` and a copy of CONTEXT.md (`--all` rewrites every section).
2. Give an agent this prompt, with no access to the benchmark (`src/questions*.ts`) or the rest of the repo: "Follow /tmp/docs-questions/prompt.md for each page file in /tmp/docs-questions: read only that folder, and write /tmp/docs-questions/out/<slug>.json." For many pages, split them across several agents.
3. `bun run --cwd packages/docs questions merge /tmp/docs-questions/out` checks each file (known anchors, 4–8 questions) and writes them into `questions/` with the current hashes.
4. `bun run --cwd packages/docs questions` (status) should report every section current; commit `questions/`.

## The benchmark

`src/questions.ts` holds 88 questions phrased as users ask them, never copied from headings, each labelled with the sections (`slug#anchor`) that answer it. `src/search.test.ts` fails below page recall@3 0.9 (a labelled answer's page among the top 3 results' pages), section recall@3 0.85 or section MRR 0.75; it prints those and section recall@5, and the misses. `src/questions-fresh.ts` holds 40 more, written before the search's second round and never tuned on; `bun scripts/benchmark.ts` scores each step of the ranking on the 88's even half (tune), odd half (check) and the fresh set. When you add a page, add questions for it; when a heading changes, the label check names the stale answers.
