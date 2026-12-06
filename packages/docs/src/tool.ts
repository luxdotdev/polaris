/** Runtime-neutral contract shared by the Polaris MCP and the Docs MCP Server (ENG-1116). */
import { Schema } from "effect";
import { page, search, type DocsBundle } from "./index";

const Text = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(2000));

export const DocsInput = Schema.Struct({
  question: Schema.optionalKey(
    Text.annotate({
      description: "A question about Polaris. Supply question or page, exactly one.",
    })
  ),
  page: Schema.optionalKey(
    Text.annotate({
      description:
        'A docs page slug, such as agent-tools; slug#anchor reads from that section on; "index" lists every page. Supply page or question, exactly one.',
    })
  ),
}).check(
  Schema.makeFilter(
    (input) =>
      (input.question === undefined) !== (input.page === undefined) ||
      "Supply exactly one of question or page."
  )
);

export type DocsInput = typeof DocsInput.Type;

const describing =
  "Ask how Polaris works: its features, CLI or MCP tools. Supply exactly one of question or page (a docs slug; page \"index\" lists them all). Returns the top 5 matching sections or the page's Markdown, capped at 8,000 characters with source URLs; a long page's cut notice names the slug#anchor to read next.";

/** The Daemon's copy: its bundle ships with the release, so it reads offline. */
export const docsDescription = `${describing} Offline, versioned documentation; the first line states the version.`;

/** The Docs MCP Server's copy: it fetches older releases' bundles from GitHub. */
export const docsSiteDescription = `${describing} Versioned documentation; the first line states the version.`;

export const docsAnnotations = { readOnlyHint: true, openWorldHint: false } as const;

export interface DocsAnswer {
  readonly text: string;
  readonly isError: boolean;
  readonly structured?: {
    readonly findings: readonly { code: string; message: string; fix: string }[];
  };
}

const limit = 8000;

const failure = (version: string, code: string, message: string, fix: string): DocsAnswer => ({
  text: `Polaris docs ${version}\n${code}: ${message}\nFix: ${fix}`,
  isError: true,
  structured: { findings: [{ code, message, fix }] },
});

/** Rank nearby slugs by shared character pairs, retaining useful suggestions for typos. */
function closeSlugs(bundle: DocsBundle, value: string): string {
  const pairs = (text: string) =>
    new Set(
      text
        .toLowerCase()
        .match(/(?=(..))/g)
        ?.map((_, i) => text.toLowerCase().slice(i, i + 2)) ?? []
    );

  const wanted = pairs(value);

  return bundle.json.pages
    .map(({ slug }) => ({
      slug,
      score: [...pairs(slug)].filter((pair) => wanted.has(pair)).length,
    }))
    .toSorted((a, b) => b.score - a.score)
    .slice(0, 5)
    .map(({ slug }) => slug)
    .join(", ");
}

/** Remove text from the last (lowest-ranked) block first, including the notice in the budget. */
function capped(header: string, blocks: readonly string[], hint: string): string {
  const full = `${header}\n\n${blocks.join("\n\n")}`;

  if (full.length <= limit) return full;
  const visible = full.slice(0, limit - 256 - hint.length).trimEnd();
  const cut = full.length - visible.length;
  const notice = `\n\nCut: ${cut} characters omitted from the end (lowest-ranked sections first, or the page remainder). ${hint}`;

  return `${visible}${notice}`;
}

const INDEX = "index";

/** Every page by group, in reading order, so a model can pick a slug. */
function contents(bundle: DocsBundle, header: string): DocsAnswer {
  const lines: string[] = [];
  let group = "";

  for (const entry of bundle.json.pages) {
    if (entry.group !== group) {
      group = entry.group;
      lines.push(`## ${group}`);
    }

    lines.push(`- ${entry.slug} — ${entry.title}`);
  }

  return {
    text: capped(
      header,
      [lines.join("\n"), 'Next: Read one with docs {page: "slug"}.'],
      "Ask a question instead."
    ),
    isError: false,
  };
}

/** The page's headed sections (not its opening text), with where each starts in its Markdown. */
function anchorsOf(bundle: DocsBundle, slug: string) {
  const index = bundle.json.pages.findIndex((entry) => entry.slug === slug);

  return bundle.json.sections.filter((section) => section.page === index && section.anchor !== "");
}

/** A page from `from` on; over the cap, the notice names the section to continue at. */
function pageText(
  header: string,
  link: string,
  markdown: string,
  slug: string,
  sections: ReadonlyArray<{ readonly anchor: string; readonly start: number }>,
  from: number
): string {
  const lead = `${header}\n\n${link}\n\n`;
  const full = `${lead}${markdown.slice(from)}`;

  if (full.length <= limit) return full;
  const visible = full.slice(0, limit - 1200).trimEnd();
  const reached = from + visible.length - lead.length;
  const later = sections.filter((section) => section.start > from);
  const left = later.filter((section) => section.start >= reached);
  const resume = later.findLast((section) => section.start < reached) ?? left[0];
  const shown = left.slice(0, 20).map((section) => `#${section.anchor}`);

  const next =
    resume === undefined
      ? "Ask a narrower question to retrieve a section."
      : `Continue with docs {page: "${slug}#${resume.anchor}"}.`;

  const listed =
    shown.length === 0
      ? ""
      : ` Sections not shown: ${shown.join(", ")}${left.length > shown.length ? ` and ${left.length - shown.length} more` : ""}.`;

  return `${visible}\n\nCut: ${full.length - visible.length} characters omitted from the end. ${next}${listed}`;
}

/** Answer from a caller-provided bundle without I/O, clocks, timers or transport dependencies. */
export function answerDocs(
  bundle: DocsBundle,
  input: DocsInput,
  options: { readonly version?: string; readonly origin?: string } = {}
): DocsAnswer {
  const version = options.version ?? bundle.version;
  const origin = (options.origin ?? "https://polaris.lux.dev").replace(/\/$/, "");
  const header = `Polaris docs ${version}`;

  if (!Schema.is(DocsInput)(input) || input.question?.trim() === "" || input.page?.trim() === "")
    return failure(
      version,
      "E-DOCS-INPUT",
      "Supply exactly one non-empty question or page slug.",
      'Call docs with {question: "How do I use Polaris?"} or {page: "agent-tools"}.'
    );

  if (input.page !== undefined) {
    const [slug = "", anchor = ""] = input.page.trim().split("#", 2);

    if (slug === INDEX) return contents(bundle, header);
    const found = page(bundle, slug);

    if (found === undefined)
      return failure(
        version,
        "E-DOCS-PAGE",
        `Unknown docs page: ${slug}.`,
        `Use a page slug (docs {page: "index"} lists them). Close slugs: ${closeSlugs(bundle, slug)}.`
      );
    const sections = anchorsOf(bundle, found.slug);
    const at = anchor === "" ? undefined : sections.find((section) => section.anchor === anchor);

    if (anchor !== "" && at === undefined)
      return failure(
        version,
        "E-DOCS-ANCHOR",
        `${found.slug} has no section #${anchor}.`,
        `Use one of: ${sections
          .slice(0, 30)
          .map((section) => `${found.slug}#${section.anchor}`)
          .join(", ")}.`
      );

    return {
      text: pageText(
        header,
        `${origin}/docs/${found.slug}${anchor === "" ? "" : `#${anchor}`}`,
        found.markdown,
        found.slug,
        sections,
        at?.start ?? 0
      ),
      isError: false,
    };
  }

  const results = search(bundle, input.question ?? "", { limit: 5 });

  if (results.length === 0)
    return failure(
      version,
      "E-DOCS-NO-MATCH",
      "No docs sections match that question.",
      `Rephrase the question or read a page with {page: "slug"}. Close slugs: ${closeSlugs(bundle, input.question ?? "")}.`
    );

  const blocks = results.map(
    (section) =>
      `## ${section.title} — ${section.heading}\n${origin}/docs/${section.slug}${section.anchor === "" ? "" : `#${section.anchor}`}\n\n${section.markdown.replace(/^#{1,3}[ \t]+[^\n]*(?:\n|$)\n*/, "")}`
  );

  return {
    text: capped(
      header,
      blocks,
      'Ask a narrower question or read the linked page with docs {page: "slug"}.'
    ),
    isError: false,
  };
}
