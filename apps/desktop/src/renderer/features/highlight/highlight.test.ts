import { describe, expect, test } from "bun:test";
import { highlightToHtml } from "./html.ts";
import { CodeStream } from "./stream.ts";

const CODE = [
  'import { x } from "./x";',
  "/* a comment",
  "   over two lines */",
  "export const port = `${x}:22`;",
  "const tag = '<b>&</b>';",
].join("\n");

/** The text a reader sees in an HTML fragment. */
const textOf = (html: string) =>
  html
    .replace(/<[^>]+>/g, "")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&amp;", "&");

describe("highlightToHtml", () => {
  test("keeps every character and escapes markup", () => {
    const html = highlightToHtml(CODE, "ts", "moonlit");

    expect(textOf(html)).toBe(CODE);
    expect(html).not.toContain("<b>");
  });
});

describe("CodeStream", () => {
  test("a line comes back once it's complete; the rest waits as plain text", () => {
    const stream = new CodeStream("ts", "moonlit");

    expect(stream.update("const a")).toEqual({ lines: [], tail: "const a" });

    const { lines, tail } = stream.update("const a = 1;\nlet b");

    expect(lines.map(textOf)).toEqual(["const a = 1;"]);
    expect(tail).toBe("let b");
    stream.dispose();
  });
});
