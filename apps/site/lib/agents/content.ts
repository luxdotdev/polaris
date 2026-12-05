/** The site as Markdown for agents: each docs page, the docs index, the home page, llms.txt and the 404. */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { type DocPage, docGroups, docPages, findDoc } from "../../components/docs/pages";
import { links, repo, site } from "../../components/links";
import { findSitePage, sitePages } from "../../components/site-pages";
import { mdxToMarkdown } from "./mdx";

export const sdkPackage = "@doellsoftware/polaris-sdk";

/** The site's root folder: `apps/site`, where Next runs the build. */
export const defaultRoot = (): string => process.cwd();

export const docUrl = (slug: string): string => `${site.origin}/docs/${slug}`;

export const docMarkdownUrl = (slug: string): string => `${docUrl(slug)}.md`;

export const docSourcePath = (slug: string, root = defaultRoot()): string =>
  join(root, "content/docs", `${slug}.mdx`);

const footer = [
  "---",
  "",
  `Polaris docs: ${site.origin}/docs. Every page as Markdown: ${site.origin}/llms.txt.`,
].join("\n");

/** One docs page as Markdown, from its MDX source; undefined when the slug isn't in the registry. */
export async function docMarkdown(slug: string, root = defaultRoot()): Promise<string | undefined> {
  const doc = findDoc(slug);

  if (!doc) return undefined;
  const source = await readFile(docSourcePath(slug, root), "utf8");
  const body = mdxToMarkdown(source, { origin: site.origin });

  return [
    `# ${doc.page.title}`,
    "",
    `> ${doc.page.description}`,
    "",
    `Section: ${doc.group}. Web page: ${docUrl(slug)}`,
    "",
    body,
    "",
    footer,
    "",
  ].join("\n");
}

export const sitePageUrl = (slug: string): string => `${site.origin}/${slug}`;

export const sitePageSourcePath = (slug: string, root = defaultRoot()): string =>
  join(root, "content/pages", `${slug}.mdx`);

/** /about, /contact or /privacy as Markdown; undefined for any other slug. */
export async function sitePageMarkdown(
  slug: string,
  root = defaultRoot()
): Promise<string | undefined> {
  const page = findSitePage(slug);

  if (!page) return undefined;
  const source = await readFile(sitePageSourcePath(slug, root), "utf8");

  return [
    `# ${page.title}`,
    "",
    `> ${page.description}`,
    "",
    `Web page: ${sitePageUrl(slug)}`,
    "",
    mdxToMarkdown(source, { origin: site.origin }),
    "",
  ].join("\n");
}

const pageLine = (page: DocPage): string =>
  `- [${page.title}](${docMarkdownUrl(page.slug)}): ${page.description}`;

const docsSections = (): string[] =>
  docGroups.flatMap((group) => [`## ${group.title}`, "", ...group.pages.map(pageLine), ""]);

/** The docs home as Markdown: every page by section. */
export function docsIndexMarkdown(): string {
  return [
    "# Polaris docs",
    "",
    "> How to run agents on your machines with Polaris, see what each one is doing, and review their work before it lands.",
    "",
    `Each page below is Markdown. The whole set in one file: ${site.origin}/llms-full.txt.`,
    "",
    ...docsSections(),
  ].join("\n");
}

const about = [
  "Polaris is a free, open source (Apache-2.0) desktop app for supervising coding agents. It runs the harnesses you already use, Claude Code and Codex, on your Mac or on any Mac or Linux machine you reach over SSH, and shows every agent session in one window. A daemon on each host keeps agent sessions running when the app is closed. Polaris stays quiet until an agent needs a decision (an approval or an answer), and its review puts the riskiest changes first. It needs no account or sign-in.",
  "",
  "The Desktop App is for macOS on Apple silicon; a Windows build is experimental and connects only to remote hosts. A Mobile App for iPhone is in TestFlight by invitation. Extensions (Raycast, Even Realities G2 glasses, or your own on the TypeScript SDK) reach the same agent sessions.",
];

const whenToUse = [
  "## When to use Polaris",
  "",
  "- Running several Claude Code or Codex agent sessions at once, on one machine or across several, and wanting one place to see their state.",
  "- Keeping agents working on a remote server or VM over SSH while your laptop sleeps, then catching up on every turn you missed.",
  "- Answering approvals and agent questions from one inbox, from a notification, or from your phone.",
  "- Reviewing what an agent changed, or a pull request, with ranked risk findings, before it merges.",
  "- Splitting one large change into tasks that several agents do in parallel (a constellation), each on its own worktree, with nothing merged before review.",
  "- Building an extension that follows agent sessions or sends commands, with the SDK on npm (`" +
    sdkPackage +
    "`).",
  "",
  "Polaris is not a harness or a model: it drives third-party harnesses and does not replace them. Agent sessions run on your own machines, not a hosted service. Agents drive Polaris through its command-line tool (`polaris`) and the Polaris MCP on each host; this site's own HTTP endpoints (update checks, downloads, docs as Markdown) are described in OpenAPI.",
  "",
];

const projectLinks = [
  "## Project",
  "",
  `- [Download for macOS](${site.origin}${links.download}): the latest release's DMG.`,
  `- [Source on GitHub](${repo}): the app, the daemon, the SDK and this site, under Apache-2.0.`,
  `- [Releases and changelog](${links.changelog})`,
  `- [SDK on npm](https://www.npmjs.com/package/${sdkPackage}): build extensions in TypeScript.`,
  ...sitePages.map(
    (page) => `- [${page.title}](${sitePageUrl(page.slug)}.md): ${page.description}`
  ),
  "",
];

const developerLinks = [
  "## For developers and agents",
  "",
  `- [Polaris CLI reference](${docMarkdownUrl("cli")}): every \`polaris\` command, including starting agent sessions from a script or an agent.`,
  `- [Polaris MCP reference](${docMarkdownUrl("mcp-reference")}): every tool the Polaris MCP gives an agent session.`,
  `- [Polaris SDK](${docMarkdownUrl("sdk")}): build extensions on \`${sdkPackage}\`.`,
  `- [OpenAPI description](${site.origin}/openapi.json): this site's HTTP endpoints (update checks, downloads, docs as Markdown). Catalog: ${site.origin}/.well-known/api-catalog.`,
  "",
];

/** The home page as Markdown. */
export function homeMarkdown(): string {
  return [
    `# ${site.name}: ${site.tagline}`,
    "",
    `> ${site.description}`,
    "",
    ...about,
    "",
    ...whenToUse,
    "## Docs",
    "",
    "Start with these, or see every page in the docs index.",
    "",
    ...docPages.slice(0, 4).map(pageLine),
    `- [All docs](${site.origin}/docs.md)`,
    "",
    ...projectLinks,
  ].join("\n");
}

/** llms.txt (llmstxt.org): what Polaris is, when to use it, and every docs page as Markdown. */
export function llmsTxt(): string {
  return [
    `# ${site.name}`,
    "",
    `> ${site.description}`,
    "",
    ...about,
    "",
    "The home page and every docs page are Markdown too: append `.md` to a docs URL, or request the page with `Accept: text/markdown`.",
    "",
    ...whenToUse,
    ...developerLinks,
    ...docsSections(),
    ...projectLinks,
    "## Optional",
    "",
    `- [Every docs page in one file](${site.origin}/llms-full.txt)`,
    `- [Sitemap](${site.origin}/sitemap.xml)`,
    "",
  ].join("\n");
}

/** llms-full.txt: the summary, then every docs page in reading order. */
export async function llmsFullTxt(root = defaultRoot()): Promise<string> {
  const pages = await Promise.all(docPages.map((page) => docMarkdown(page.slug, root)));

  return [
    `# ${site.name} docs, complete`,
    "",
    `> ${site.description}`,
    "",
    ...about,
    "",
    ...pages.filter((page) => page !== undefined),
  ].join("\n");
}

const downloads = {
  mac: {
    title: "Download Polaris for macOS",
    lines: [
      `A browser that opens ${site.origin}${links.download} gets the newest stable release's DMG (Apple silicon) from GitHub Releases. With no stable release, it gets the releases page.`,
      "",
      "- Requires a Mac with Apple silicon.",
      `- Every version, with notes and checksums: ${links.changelog}`,
      `- Install and first launch: ${docMarkdownUrl("install")}`,
    ],
  },
  windows: {
    title: "Download Polaris for Windows (experimental)",
    lines: [
      `A browser that opens ${site.origin}${links.windows.detect} gets the newest stable release's Windows installer from GitHub Releases, for x64 or arm64 (\`?arch=x64\` or \`?arch=arm64\`; without it, the browser's architecture).`,
      "",
      "- The Windows build is experimental and unsigned. It connects only to remote hosts.",
      `- Every version: ${links.changelog}`,
      `- Install: ${docMarkdownUrl("install")}`,
    ],
  },
} as const;

/** What /download/mac or /download/windows does, for an agent that asked for Markdown instead of the binary. */
export function downloadMarkdown(os: string): string | undefined {
  const download = os === "mac" || os === "windows" ? downloads[os] : undefined;

  if (!download) return undefined;

  return [`# ${download.title}`, "", ...download.lines, ""].join("\n");
}

/** The body of a 404 for agents that asked for Markdown. */
export function notFoundMarkdown(): string {
  return [
    "# Page not found",
    "",
    "There is no page at this address on polaris.lux.dev.",
    "",
    `- [Docs index](${site.origin}/docs.md)`,
    `- [Every page, for agents](${site.origin}/llms.txt)`,
    `- [Sitemap](${site.origin}/sitemap.xml)`,
    "",
  ].join("\n");
}
