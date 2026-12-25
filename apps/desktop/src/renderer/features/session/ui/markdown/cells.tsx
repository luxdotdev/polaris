/**
 * Table cells for Markdown (DESIGN.md, Markdown tables): a cell of prose or a long path is marked
 * `data-long`, so `markdown.css` keeps its column a readable width and lets a long word break.
 */
import type { Element, ElementContent } from "hast";
import type { ComponentProps } from "react";
import type { Components } from "./words/Markup.tsx";

/** About the characters that fit on one line at a long cell's least width. */
const LONG_CHARS = 28;

const lengthOf = (node: ElementContent): number => {
  if (node.type === "text") return node.value.length;

  return node.type === "element" ? charsIn(node) : 0;
};

const charsIn = (element: Element): number =>
  element.children.reduce((total, child) => total + lengthOf(child), 0);

export const TABLE_CELLS: Components = {
  td: ({ node, ...props }: ComponentProps<"td"> & { readonly node?: Element }) => (
    <td {...props} data-long={node !== undefined && charsIn(node) > LONG_CHARS ? "" : undefined} />
  ),
};
