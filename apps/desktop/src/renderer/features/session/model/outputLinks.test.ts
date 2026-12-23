import { describe, expect, test } from "bun:test";
import { MAX_LINKS, outputRuns } from "./outputLinks.ts";

/** Each link as "text → what it opens". */
const links = (text: string, windows = false) =>
  outputRuns(text, windows).flatMap((run) => {
    if (run.kind === "text") return [];

    if (run.kind === "url") return [`${run.text} → ${run.url}`];

    return [
      `${run.text} → ${[run.path, run.line, run.column].filter((p) => p !== null).join("|")}`,
    ];
  });

describe("paths, as tools print them", () => {
  test.each([
    ["tsc", "src/a.ts(12,5): error TS2322", ["src/a.ts(12,5) → src/a.ts|12|5"]],
    [
      "a stack frame",
      "    at run (/code/x/b.tsx:3:14)",
      ["/code/x/b.tsx:3:14 → /code/x/b.tsx|3|14"],
    ],
    ["grep -n", "src/a.ts:12:  const x = 1", ["src/a.ts:12 → src/a.ts|12"]],
    ["grep of a number", "src/a.css:12:34px", ["src/a.css:12 → src/a.css|12"]],
    ["git status", "\tmodified:   apps/x/README.md", ["apps/x/README.md → apps/x/README.md"]],
    [
      "a hidden folder",
      ".github/workflows/ci.yml",
      [".github/workflows/ci.yml → .github/workflows/ci.yml"],
    ],
    ["a parent folder", "../lib/a.rs:4", ["../lib/a.rs:4 → ../lib/a.rs|4"]],
    ["the home folder", "wrote ~/notes/a.md.", ["~/notes/a.md → ~/notes/a.md"]],
    ["a bare name with a line", "log.ts:3 failed", ["log.ts:3 → log.ts|3"]],
    [
      "a git diff's header",
      "diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n+import a/b.ts",
      [
        "a/src/a.ts → src/a.ts",
        "b/src/a.ts → src/a.ts",
        "a/src/a.ts → src/a.ts",
        "b/src/a.ts → src/a.ts",
        "a/b.ts → a/b.ts",
      ],
    ],
  ])("%s", (_, text, expected) => {
    expect(links(text)).toEqual(expected);
  });

  test.each([
    ["words, versions, times and ports", "and/or v1.2.3 10:30 localhost:3000 index.ts node.js"],
    ["a host without a scheme", "see example.com/docs/a.md and github.com/o/r/a.ts:4"],
    ["a binary", "dist/app.wasm lib/x.so"],
    ["another scheme's path", "file:///etc/a.json ssh://git@h/x/a.ts:3 git+https://h/o/a.ts"],
  ])("%s stay text", (_, text) => {
    expect(links(text)).toEqual([]);
  });

  test("a drive and backslashes are a path only on a Windows Host", () => {
    const text = "C:\\repo\\src\\a.ts:7 and src\\b.ts(2,1)";

    expect(links(text, true)).toEqual([
      "C:\\repo\\src\\a.ts:7 → C:\\repo\\src\\a.ts|7",
      "src\\b.ts(2,1) → src\\b.ts|2|1",
    ]);
    expect(links(text, false)).toEqual([]);
  });

  test("a network share never links: opening it would sign in to another machine", () => {
    expect(links("\\\\evil\\share\\a.ts:1 //evil/share/a.ts:1", true)).toEqual([]);
  });
});

describe("URLs", () => {
  test.each([
    ["ends before a sentence's punctuation", "See https://a.dev/x.", "https://a.dev/x"],
    ["ends before the bracket around it", "(https://a.dev/x)", "https://a.dev/x"],
    ["keeps its own brackets", "https://a.dev/w_(x)", "https://a.dev/w_(x)"],
    ["ends at a quote", '{"url":"https://a.dev/x"}', "https://a.dev/x"],
    ["ends at an escape code", "\u001b[4m https://a.dev/x\u001b[0m", "https://a.dev/x"],
    ["ends at a character that reorders text", "https://a.dev/\u202egpj.exe", "https://a.dev/"],
    ["ends at a backslash", "https://a.dev\\@evil.dev", "https://a.dev"],
  ])("%s", (_, text, url) => {
    expect(outputRuns(text, false).flatMap((r) => (r.kind === "url" ? [r.text] : []))).toEqual([
      url,
    ]);
  });

  test("a lookalike host shows its real name in what opens", () => {
    // The first letter is Cyrillic.
    expect(links("https://\u0430pple.com/")).toEqual([
      "https://\u0430pple.com/ → https://xn--pple-43d.com/",
    ]);
  });

  test.each([
    "javascript:alert(1)",
    "javascript://a.dev/%0aalert(1)",
    "data:text/html,x",
    "file:///etc/passwd",
    "polaris://session/h/s",
    "vscode://file/etc/a.ts",
    "https://github.com@evil.dev/a.ts",
    "http://user:secret@a.dev/",
    "http://",
  ])("%s stays text", (text) => {
    expect(outputRuns(text, false)).toEqual([{ kind: "text", text }]);
  });
});

test("a long listing links its first paths and keeps the rest as text", () => {
  const text = Array.from({ length: MAX_LINKS + 50 }, (_, i) => `src/f${i}.ts`).join("\n");
  const runs = outputRuns(text, false);

  expect(runs.filter((run) => run.kind === "file")).toHaveLength(MAX_LINKS);
  expect(runs.map((run) => run.text).join("")).toBe(text);
});

test.each([
  ["dots", "a.".repeat(50_000)],
  ["parents", "../".repeat(50_000)],
  ["letters", "a".repeat(150_000)],
  ["brackets after a URL", `https://a.dev/${")".repeat(100_000)}`],
])("a hostile line of %s is read in linear time, else this test times out", (_, text) => {
  const runs = outputRuns(text, true);

  expect(runs.map((run) => run.text).join("")).toBe(text);
});
