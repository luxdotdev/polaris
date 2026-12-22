import { describe, expect, test } from "bun:test";
import { type Node, rehypeSoftBreaks } from "./softBreaks.ts";

const text = (value: string): Node => ({ type: "text", value });

const el = (tagName: string, children: Array<Node>): Node => ({
  type: "element",
  tagName,
  children,
});

const run = (tree: Node): Node => {
  rehypeSoftBreaks()(tree);

  return tree;
};

/** Each child as its text length, or its tag. */
const childPieces = (node: Node | undefined): ReadonlyArray<string | number> =>
  node !== undefined && "children" in node && node.children !== undefined
    ? node.children.map((c) =>
        "value" in c ? c.value.length : "tagName" in c ? c.tagName : c.type
      )
    : [];

describe("soft breaks in Markdown", () => {
  test("a long run in prose gets a <wbr> every 64 characters", () => {
    const p = el("p", [text("y".repeat(130))]);

    run({ type: "root", children: [p] });
    expect(childPieces(p)).toEqual([64, "wbr", 64, "wbr", 2]);
  });

  test("code blocks and math are left alone", () => {
    const long = "y".repeat(130);
    const code = el("code", [text(long)]);
    const label = el("text", [text(long)]);

    run({ type: "root", children: [el("pre", [code]), el("svg", [label])] });
    expect([childPieces(code), childPieces(label)]).toEqual([[130], [130]]);
  });
});
