import { describe, expect, test } from "bun:test";
import { sectionSpans } from "./page";

const markdown = `# Polaris MCP

> Tools for agents.

Intro text.

## Retries and \`requestId\`

Send the same id.

\`\`\`md
## Not a heading, inside a fence
\`\`\`

### \`search_history\`

Finds turns.

#### A deeper heading stays inside its h3

## The harness's **own** terminal

Last.
`;

describe("sectionSpans", () => {
  const spans = sectionSpans(markdown, "Polaris MCP");

  test("splits at h2 and h3 only, never inside a code fence", () => {
    expect(spans.map((span) => span.heading)).toEqual([
      "Polaris MCP",
      "Retries and requestId",
      "search_history",
      "The harness's own terminal",
    ]);
  });

  test("anchors match the site's heading ids, underscores kept", () => {
    expect(spans.map((span) => span.anchor)).toEqual([
      "",
      "retries-and-requestid",
      "search_history",
      "the-harnesss-own-terminal",
    ]);
  });

  test("the sections cover the page with nothing lost", () => {
    expect(spans.map((span) => markdown.slice(span.start, span.end)).join("")).toBe(markdown);
    expect(markdown.slice(spans[2]!.start, spans[2]!.end)).toContain("#### A deeper heading");
  });
});
