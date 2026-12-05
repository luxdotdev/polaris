import { beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { buildBundle, siteOrigin } from "./build";
import { type DocsBundle, loadBundle, page, search } from "./index";
import { questions } from "./questions";

const contentDir = join(import.meta.dirname, "../../../apps/site/content/docs");

let bundle: DocsBundle;

// Building the whole bundle takes over the 5 s hook default on a loaded CI runner.
const BUILD_TIMEOUT_MS = 20_000;

beforeAll(async () => {
  const json = await buildBundle({
    contentDir,
    glossaryPath: join(import.meta.dirname, "../../../CONTEXT.md"),
    origin: siteOrigin,
    version: "0.0.0-test",
    commit: "test",
  });

  bundle = loadBundle(JSON.stringify(json));
}, BUILD_TIMEOUT_MS);

const key = (result: { readonly slug: string; readonly anchor: string }) =>
  `${result.slug}#${result.anchor}`;

describe("the bundle", () => {
  test("refuses JSON that is not a docs bundle", () => {
    expect(() => loadBundle(JSON.stringify({ format: 1, pages: [] }))).toThrow();
  });

  test("a page has its sections in order, each linking to its heading", () => {
    const found = page(bundle, "remote-hosts");

    const hostKey = found?.sections.find(
      (section) => section.anchor === "when-the-host-key-changes"
    );

    expect(found?.sections[0]?.url).toBe(`${siteOrigin}/docs/remote-hosts`);
    expect(hostKey?.url).toBe(`${siteOrigin}/docs/remote-hosts#when-the-host-key-changes`);
    expect(hostKey?.markdown).toStartWith("## When the host key changes");
    expect(page(bundle, "no-such-page")).toBeUndefined();
  });

  test("bundle pages and every section omit the site Markdown footer", () => {
    for (const entry of bundle.json.pages) expect(entry.markdown).not.toContain("Polaris docs:");

    for (const section of bundle.sections) expect(section.markdown).not.toContain("Polaris docs:");
  });

  test("search ranks best first and honours the limit", () => {
    const results = search(bundle, "unlink my phone", { limit: 3 });
    const scores = results.map((result) => result.score);

    expect(results).toHaveLength(3);
    expect(scores).toEqual(scores.toSorted((a, b) => b - a));
    expect(search(bundle, "the and of")).toEqual([]);
  });
});

describe("the search benchmark", () => {
  test("every labelled answer is a section in the docs", () => {
    const known = new Set(bundle.sections.map(key));
    const unknown = questions.flatMap((q) => q.answers.filter((answer) => !known.has(answer)));

    expect(unknown).toEqual([]);
  });

  test("page recall@3 >= 0.9, section recall@3 >= 0.85 and section MRR >= 0.75", () => {
    const runs = questions.map((q) => {
      const results = search(bundle, q.question, { limit: 10 }).map(key);
      const rank = results.findIndex((result) => q.answers.includes(result)) + 1;
      const pages = new Set(q.answers.map((answer) => answer.split("#")[0]));
      const pageHit = results.slice(0, 3).some((result) => pages.has(result.split("#")[0]));

      return { ...q, rank, pageHit, top: results.slice(0, 3) };
    });

    const share = (hit: (run: (typeof runs)[number]) => boolean) =>
      runs.filter(hit).length / runs.length;

    const recall3 = share((run) => run.rank >= 1 && run.rank <= 3);
    const recall5 = share((run) => run.rank >= 1 && run.rank <= 5);
    const pageRecall3 = share((run) => run.pageHit);
    const mrr = runs.reduce((sum, run) => sum + (run.rank > 0 ? 1 / run.rank : 0), 0) / runs.length;

    console.log(
      [
        `docs search, ${runs.length} questions:`,
        `  page recall@3     ${pageRecall3.toFixed(3)} (gate 0.9)`,
        `  section recall@3  ${recall3.toFixed(3)} (gate 0.85)`,
        `  section MRR       ${mrr.toFixed(3)} (gate 0.75)`,
        `  section recall@5  ${recall5.toFixed(3)}`,
      ].join("\n")
    );

    for (const miss of runs.filter((run) => run.rank === 0 || run.rank > 3))
      console.log(
        `  miss (rank ${miss.rank || "-"}${miss.pageHit ? ", page found" : ""}): "${miss.question}" wants ${miss.answers.join(", ")}; got ${miss.top.join(", ")}`
      );

    expect(pageRecall3).toBeGreaterThanOrEqual(0.9);
    expect(recall3).toBeGreaterThanOrEqual(0.85);
    expect(mrr).toBeGreaterThanOrEqual(0.75);
  });
});
