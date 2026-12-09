import { expect, test } from "bun:test";
import { isProseUserQuestion } from "./proseQuestion.ts";

test.each([
  [
    "lettered choices with Markdown",
    "Decision needed:\n- **A)** Keep SQLite\n- **B)** Move to Postgres\n- **C)** Defer the migration",
    true,
  ],
  ["bare numbered choices", "1. SQLite\n2. Postgres\n3. MySQL", true],
  ["inline lettered choices", "A) Keep SQLite or B) Move to Postgres", true],
  [
    "inline choices with a prose prefix and Markdown labels",
    "I can either **A)** keep SQLite or **C)** move to Postgres.",
    true,
  ],
  ["non-consecutive lettered choices", "A) Keep SQLite\nC) Move to Postgres", true],
  ["non-consecutive numbered choices", "1. Keep SQLite\n3. Move to Postgres", true],
  ["comma-separated letters", "A) Keep SQLite, B) Move to Postgres, C) Defer", true],
  ["inline numbers", "Either 1) keep SQLite or 2) move to Postgres.", true],
  ["inline numbers without a conjunction", "Options: (1) keep SQLite (2) move to Postgres", true],
  ["comma-separated numeric choices", "Options: 1. Keep SQLite, 3. Move to Postgres", true],
  ["repeated inline numbers", "1) Keep SQLite or 1) Move to Postgres", false],
  ["repeated inline labels", "A) Keep SQLite or A) Move to Postgres", false],
  ["repeated list labels", "A) Keep SQLite\nA) Move to Postgres", false],
  [
    "inline choices inside a code fence",
    "```md\nA) Keep SQLite or B) Move to Postgres\n```",
    false,
  ],
  [
    "non-consecutive progress items",
    "## Progress\n1. Importer and parser\n3. Integration checks",
    false,
  ],
  ["bold dash labels", "Decision needed:\n**1 —** Ship now\n**2 —** Wait for CI", true],
  ["numbered choices under next steps", "Next steps:\n1. Roll out now\n2. Wait for CI", true],
  [
    "an explicit alternative under a Markdown next steps heading",
    "## Next steps\n1. Keep SQLite\n2. Or move to Postgres",
    true,
  ],
  [
    "bold parenthesized labels with dashes under next steps",
    "**Next steps:**\n- **(1)** — Merge today\n- **(2)** — Wait for review",
    true,
  ],
  ["parenthesized choices", "(1) Cut a patch\n\n(2) Wait for the next release", true],
  ["explicit option labels", "Option A: Merge today\nOption B: Wait for CI", true],
  [
    "numbered choices following progress",
    "The parser works.\n\nOptions for rollout:\n1. Roll out to internal users\n2. Roll out to everyone",
    true,
  ],
  [
    "a question after a progress sentence",
    "The patch is ready. Would you like me to merge it?",
    true,
  ],
  ["a selection question without a pronoun", "Which database should the importer use?", true],
  ["a decision request", "Should we plan for a breaking change?", true],
  ["a permission question", "Can I merge the PR now?", true],
  ["a request for direction", "What should I do next?", true],
  ["numbered check results", "1. Build: green\n2. Lint: skipped\n3. Type check: passed", false],
  ["a question about a preference", "Any preference on the base branch?", true],
  [
    "a question following a code example",
    "```ts\nconst mode = 'batch';\n```\nCould you confirm the default mode?",
    true,
  ],
  ["a routine progress summary", "The importer is working and the focused tests passed.", false],
  [
    "numbered status under a heading",
    "## Progress\n\n1. Importer and parser\n2. Release notes\n3. Integration checks",
    false,
  ],
  [
    "numbered progress without a heading",
    "1. Added the importer\n2. Fixed the schema\n3. Updated the README",
    false,
  ],
  [
    "numbered status labels",
    "1. Migration complete\n2. Unit tests passing\n3. Docs pending",
    false,
  ],
  [
    "a numbered checklist of planned work",
    "Next steps:\n1. Review the migration\n2. Run CI\n3. Update the PR",
    false,
  ],
  [
    "next steps with a wait that is part of the plan",
    "Next steps:\n1. Start the build now\n2. Wait for it to finish\n3. Update the PR",
    false,
  ],
  [
    "dash-labelled progress under a heading",
    "## Progress\n- **(1)** — Importer and parser\n- **(2)** — Release notes",
    false,
  ],
  ["one numbered item", "1. Postgres", false],
  ["a rhetorical question", "Why did the migration fail? The existing table was locked.", false],
  ["a question mark in a URL", "Verified https://localhost/search?q=import", false],
  [
    "choices and a question inside a code fence",
    "Example response:\n```md\nWould you prefer this?\nA) SQLite\nB) Postgres\n```\nThe test passes.",
    false,
  ],
  [
    "an unclosed tilde code fence",
    "Example:\n~~~~text\n~~~\n1) SQLite\n2) Postgres\nDo you approve?",
    false,
  ],
  ["empty output", "\n ", false],
] as const)("%s", (_name, text, expected) => {
  expect(isProseUserQuestion(text)).toBe(expected);
});
