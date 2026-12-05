# @polaris/docs

The Polaris docs as data (ENG-1116): the table of contents, the MDX→Markdown converter, sections, and a BM25 search index, bundled into `docs-bundle.json`. The site serves `/docs/<slug>.md`, `llms.txt` and `llms-full.txt` from the same converter; the Docs MCP Server and the Daemon read the bundle.

## Exports

| Export | Runs in | What |
|---|---|---|
| `@polaris/docs` | Daemon, browser | `loadBundle(text)`, `search(bundle, query, { limit })` (ranked sections with `score`), `page(bundle, slug)`, `slugify`, `tokenize`. No remark, no Node APIs. |
| `@polaris/docs/pages` | anywhere | `docGroups`, `docPages`, `findDoc`: the one table of contents (`apps/site/components/docs/pages.ts` re-exports it). |
| `@polaris/docs/markdown` | Node, Bun | `mdxToMarkdown`, `pageMarkdown` (a page as served at `.md`), `sectionSpans`. |
| `@polaris/docs/build` | Node, Bun | `buildBundle(options)`: reads `apps/site/content/docs/*.mdx`. |

## The bundle

`bun run --cwd packages/docs build` writes `dist/docs-bundle.json` and prints its size (about 620 KB, 166 KB gzipped):

- `version` (`POLARIS_VERSION`, else `apps/desktop/package.json`) and `commit` (`VERCEL_GIT_COMMIT_SHA`, `GITHUB_SHA`, else `git rev-parse HEAD`).
- `pages`: slug, title, description, group, keywords, URL and the page's Markdown.
- `sections`: the page split at h2 and h3; `anchor` is the site's heading id (`slugify`), `""` for the text before the first h2. A section is `start`..`end` of its page's Markdown.
- `index`: per field, each section's length in tokens, and per term flat `[section, field, tf]` triples.

## Search

BM25F over five fields: page title (2), section heading (5), page keywords (1), page description (0.5) and section body (1), with `k1` 2. Tokens are lowercased, split on anything but letters and digits, stop words dropped, and lightly stemmed (`tokenize.ts`). Each query word also searches its synonyms (`synonyms.ts`), the words users say for the docs' words.

## The benchmark

`src/questions.ts` holds questions phrased as users ask them, never copied from headings, each labelled with the sections (`slug#anchor`) that answer it. `src/search.test.ts` fails below recall@3 0.9 or MRR 0.75 and prints the misses. When you add a page, add questions for it; when a heading changes, the label check names the stale answers.
