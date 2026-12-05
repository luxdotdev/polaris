import { beforeAll, describe, expect, test } from "bun:test";
import { join } from "node:path";
import { buildBundle, siteOrigin } from "./build";
import { type DocsBundle, loadBundle, page, search } from "./index";
import { questions } from "./questions";

const contentDir = join(import.meta.dirname, "../../../apps/site/content/docs");

let bundle: DocsBundle;

beforeAll(async () => {
  const json = await buildBundle({
    contentDir,
    glossaryPath: join(import.meta.dirname, "../../../CONTEXT.md"),
    origin: siteOrigin,
    version: "0.0.0-test",
    commit: "test",
  });

  bundle = loadBundle(JSON.stringify(json));
});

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

  test("finds an answer in the top 3 for 90% of questions, with an MRR of at least 0.75", () => {
    const runs = questions.map((q) => {
      const results = search(bundle, q.question, { limit: 10 }).map(key);
      const rank = results.findIndex((result) => q.answers.includes(result)) + 1;

      return { ...q, rank, top: results.slice(0, 3) };
    });

    const recall = runs.filter((run) => run.rank >= 1 && run.rank <= 3).length / runs.length;
    const mrr = runs.reduce((sum, run) => sum + (run.rank > 0 ? 1 / run.rank : 0), 0) / runs.length;
    const misses = runs.filter((run) => run.rank === 0 || run.rank > 3);

    console.log(
      `docs search: ${runs.length} questions, recall@3 ${recall.toFixed(3)}, MRR ${mrr.toFixed(3)}`
    );

    for (const miss of misses)
      console.log(
        `  miss (rank ${miss.rank || "-"}): "${miss.question}" wants ${miss.answers.join(", ")}; got ${miss.top.join(", ")}`
      );

    expect(recall).toBeGreaterThanOrEqual(0.9);
    expect(mrr).toBeGreaterThanOrEqual(0.75);
  });
});
