import { beforeAll, expect, test } from "bun:test";
import { join } from "node:path";
import { Schema } from "effect";
import { buildBundle, siteOrigin } from "./build";
import { fromJson, type DocsBundle, search } from "./index";
import { answerDocs, DocsInput } from "./tool";

let bundle: DocsBundle;

// Building the whole bundle takes over the 5 s hook default on a loaded CI runner.
const BUILD_TIMEOUT_MS = 20_000;

beforeAll(async () => {
  bundle = fromJson(
    await buildBundle({
      contentDir: join(import.meta.dirname, "../../../apps/site/content/docs"),
      glossaryPath: join(import.meta.dirname, "../../../CONTEXT.md"),
      origin: siteOrigin,
      version: "test-version",
      commit: "test",
    })
  );
}, BUILD_TIMEOUT_MS);

test("question answers contain the top five sections in rank order", () => {
  const question = "phone notifications";
  const results = search(bundle, question, { limit: 5 });
  const answer = answerDocs(bundle, { question });
  expect(results).toHaveLength(5);
  expect(answer.isError).toBe(false);
  expect(answer.text).toStartWith("Polaris docs test-version\n");
  expect(answer.text.length).toBeLessThanOrEqual(8000);
  let previous = -1;

  for (const section of results) {
    const position = answer.text.indexOf(`## ${section.title} — ${section.heading}`);
    expect(position).toBeGreaterThan(previous);
    expect(answer.text).toContain(
      section.markdown.slice(section.markdown.indexOf("\n") + 1).trim()
    );
    expect(answer.text).toContain(section.url);
    previous = position;
  }
});

test("question answers have one heading per section and page answers retain their headings", () => {
  const answer = answerDocs(bundle, { question: "phone notifications" });
  expect(answer.text.match(/^#{1,3} /gm)).toHaveLength(5);
  const full = answerDocs(bundle, { page: "extensions" });
  expect(full.text).toContain("## Build your own");
  expect(full.text).not.toContain("Polaris docs:");
});

test("oversized answers keep the best sections and report the cut inside the cap", () => {
  const question = "agent sessions";
  const ranked = search(bundle, question, { limit: 5 });

  const long = {
    ...bundle,
    sections: bundle.sections.map((section) => ({
      ...section,
      markdown: `${section.id}:` + "content ".repeat(2000),
    })),
  };

  const answer = answerDocs(long, { question });
  expect(answer.text.length).toBeLessThanOrEqual(8000);
  expect(answer.text).toContain(`## ${ranked[0]!.title} — ${ranked[0]!.heading}`);
  expect(answer.text).not.toContain(`## ${ranked[1]!.title} — ${ranked[1]!.heading}`);
  expect(answer.text).toContain("Cut:");
  expect(answer.text).toContain("Ask a narrower question");
});

test("page answers cap the Markdown, state the chosen version and use the chosen origin", () => {
  const long = {
    ...bundle,
    json: {
      ...bundle.json,
      pages: bundle.json.pages.map((entry) => ({ ...entry, markdown: "page body ".repeat(2000) })),
    },
  };

  const answer = answerDocs(
    long,
    { page: "agent-tools" },
    { version: "0.11.9", origin: "https://example.test/" }
  );

  expect(answer.isError).toBe(false);
  expect(answer.text).toStartWith("Polaris docs 0.11.9\n");
  expect(answer.text).toContain("https://example.test/docs/agent-tools");
  expect(answer.text).toContain("page body");
  expect(answer.text).toContain("Cut:");
  expect(answer.text.length).toBeLessThanOrEqual(8000);
});

test("unknown pages suggest close slugs and a no-match question has an actionable finding", () => {
  const missing = answerDocs(bundle, { page: "agent-tols" });
  expect(missing.isError).toBe(true);
  expect(missing.structured?.findings[0]?.code).toBe("E-DOCS-PAGE");
  expect(missing.structured?.findings[0]?.fix).toContain("agent-tools");
  const noMatch = answerDocs(bundle, { question: "zzzzzzzyyyyy" });
  expect(noMatch.isError).toBe(true);
  expect(noMatch.structured?.findings[0]?.code).toBe("E-DOCS-NO-MATCH");
  expect(noMatch.structured?.findings[0]?.fix).toContain("Rephrase");
});

test("the shared input schema refuses neither, both, blank and excessive input", () => {
  for (const input of [
    {},
    { question: "x", page: "y" },
    { page: "" },
    { question: "x".repeat(2001) },
  ])
    expect(Schema.is(DocsInput)(input)).toBe(false);
  expect(answerDocs(bundle, { question: " " }).isError).toBe(true);
});
