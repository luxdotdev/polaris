import { describe, expect, test } from "bun:test";
import { SessionId } from "@polaris/protocol";
import { parseUnifiedDiff } from "./model/diff.ts";
import { withAlsoChanged } from "./model/otherChanges.ts";
import { diffRows, fileColumns, lineColumns } from "./diffRows.ts";

describe("lineColumns", () => {
  test.each([
    ["plain ASCII is one cell a character", "const a = 1;", 12],
    ["a leading tab reaches the first stop", "\treturn", 14],
    ["a tab mid-line reaches the next stop", "ab\tc", 9],
    ["CJK takes two cells", "名前", 4],
    ["an emoji takes two cells, not its two UTF-16 units", "ok 🚀", 5],
  ])("%s", (_name, text, columns) => {
    expect(lineColumns(text)).toBe(columns);
  });
});

const PATCH = `diff --git a/a.ts b/a.ts
--- a/a.ts
+++ b/a.ts
@@ -1,2 +1,2 @@
 short
-${"x".repeat(300)}
+y
diff --git a/b.ts b/b.ts
--- a/b.ts
+++ b/b.ts
@@ -1 +1 @@
-${"z".repeat(40)}
+${"w".repeat(120)}
`;

describe("fileColumns", () => {
  test("each file is as wide as its own widest line, not another file's", () => {
    expect(parseUnifiedDiff(PATCH).map(fileColumns)).toEqual([300, 120]);
  });
});

describe("a file another Agent Session changed too", () => {
  const files = withAlsoChanged(parseUnifiedDiff(PATCH), [
    { path: "a.ts" },
    {
      path: "b.ts",
      alsoChangedBy: [
        { sessionId: SessionId.make("s2"), title: "Water the plums" },
        { sessionId: SessionId.make("s3"), title: "" },
        { sessionId: null, title: "" },
      ],
    },
  ]);

  const notes = (folded: ReadonlySet<string>) =>
    diffRows(files, folded).flatMap((row) => (row.kind === "note" ? [[row.key, row.text]] : []));

  test("says who above its lines, and only in that file", () => {
    expect(notes(new Set())).toEqual([
      [
        "b.ts:shared",
        "Also changed by Water the plums, an untitled agent session, another agent session",
      ],
    ]);
    expect(notes(new Set(["b.ts"]))).toEqual([]);
  });
});
