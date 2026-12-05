/**
 * A docs page's MDX as plain Markdown for agents: imports and expressions removed, the docs' own
 * components (Callout, Steps, Terms, Ui, Kbd, Figure) turned into Markdown, every other component
 * replaced by a one-line note, and site-relative links made absolute.
 */
import type { BlockContent, ListItem, Paragraph, PhrasingContent, Root, RootContent } from "mdast";
import remarkGfm from "remark-gfm";
import remarkMdx from "remark-mdx";
import remarkParse from "remark-parse";
import remarkStringify from "remark-stringify";
import { Predicate } from "effect";
import { unified } from "unified";

type Jsx = Extract<RootContent, { type: "mdxJsxFlowElement" | "mdxJsxTextElement" }>;

type ConvertAll = (nodes: readonly RootContent[]) => RootContent[];

type Convert = (element: Jsx, children: RootContent[], convertAll: ConvertAll) => RootContent[];

export type MarkdownOptions = {
  /** The site's origin, such as `https://polaris.lux.dev`; links starting with `/` get it. */
  readonly origin: string;
};

const dropped = new Set(["mdxjsEsm", "mdxFlowExpression", "mdxTextExpression"]);

const phrasingTypes = new Set([
  "text",
  "strong",
  "emphasis",
  "delete",
  "inlineCode",
  "link",
  "linkReference",
  "image",
  "imageReference",
  "break",
  "html",
  "footnoteReference",
]);

const calloutLabels = new Map([
  ["note", "Note"],
  ["tip", "Tip"],
  ["caution", "Caution"],
  ["warning", "Warning"],
]);

/** Nodes standing in for an interactive component; a captioned Figure drops them for its caption. */
const placeholders = new WeakSet<RootContent>();

function attribute(element: Jsx, name: string): string | undefined {
  for (const attr of element.attributes) {
    if (attr.type === "mdxJsxAttribute" && attr.name === name && Predicate.isString(attr.value))
      return attr.value;
  }

  return undefined;
}

function textOf(nodes: readonly RootContent[]): string {
  return nodes
    .map((node) => {
      if ("value" in node && Predicate.isString(node.value)) return node.value;

      return "children" in node ? textOf(node.children) : "";
    })
    .join("");
}

function isPhrasing(node: RootContent): node is PhrasingContent {
  return phrasingTypes.has(node.type);
}

/** Wraps runs of inline nodes in paragraphs, so the result can sit in a list item or a quote. */
function asBlocks(nodes: readonly RootContent[]): BlockContent[] {
  const blocks: BlockContent[] = [];
  let run: PhrasingContent[] = [];

  const flush = () => {
    if (run.some((node) => node.type !== "text" || node.value.trim() !== ""))
      blocks.push({ type: "paragraph", children: run });
    run = [];
  };

  for (const node of nodes) {
    if (isPhrasing(node)) {
      run.push(node);
      continue;
    }

    flush();
    // SAFETY: conversion leaves only mdast flow nodes here (no MDX nodes, definitions or rows).
    blocks.push(node as BlockContent);
  }

  flush();

  return blocks;
}

/** Puts `lead` at the start of the first paragraph, or in a paragraph of its own. */
function withLead(lead: PhrasingContent[], blocks: BlockContent[]): BlockContent[] {
  const [first, ...rest] = blocks;

  if (first?.type === "paragraph")
    return [{ ...first, children: [...lead, ...first.children] }, ...rest];

  return [{ type: "paragraph", children: lead }, ...blocks];
}

function humanName(name: string): string {
  const words = name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase();

  return words.charAt(0).toUpperCase() + words.slice(1);
}

function placeholder(element: Jsx): RootContent[] {
  const note: PhrasingContent = {
    type: "emphasis",
    children: [
      {
        type: "text",
        value: `(Interactive figure on the web page: ${humanName(element.name ?? "")}.)`,
      },
    ],
  };

  const node: RootContent =
    element.type === "mdxJsxTextElement" ? note : { type: "paragraph", children: [note] };

  placeholders.add(node);

  return [node];
}

function listItem(children: BlockContent[]): ListItem {
  return { type: "listItem", spread: false, children };
}

/** The `name` elements under `element`: one per line, they parse as inline elements in a paragraph. */
function childElements(element: Jsx, name: string): Jsx[] {
  return element.children
    .flatMap((child) => (child.type === "paragraph" ? child.children : [child]))
    .filter(
      (child): child is Jsx =>
        (child.type === "mdxJsxFlowElement" || child.type === "mdxJsxTextElement") &&
        child.name === name
    );
}

function termItem(term: Jsx, children: readonly RootContent[]): ListItem {
  const lead: PhrasingContent[] = [
    { type: "strong", children: [{ type: "text", value: attribute(term, "name") ?? "" }] },
    { type: "text", value: ": " },
  ];

  return listItem(withLead(lead, asBlocks(children)));
}

const handlers = {
  Ui: (_, children) => [{ type: "strong", children: asPhrasing(children) }],
  Kbd: (_, children) => [{ type: "inlineCode", value: textOf(children) }],
  Step: (_, children) => children,
  Callout: (element, children) => {
    const kind = attribute(element, "kind") ?? "note";
    const label = attribute(element, "title") ?? calloutLabels.get(kind) ?? "Note";

    const lead: PhrasingContent[] = [
      { type: "strong", children: [{ type: "text", value: `${label}.` }] },
      { type: "text", value: " " },
    ];

    return [{ type: "blockquote", children: withLead(lead, asBlocks(children)) }];
  },
  Steps: (element, _, convertAll) => [
    {
      type: "list",
      ordered: true,
      spread: false,
      children: childElements(element, "Step").map((step) =>
        listItem(asBlocks(convertAll(step.children)))
      ),
    },
  ],
  Terms: (element, _, convertAll) => [
    {
      type: "list",
      ordered: false,
      spread: false,
      children: childElements(element, "Term").map((term) =>
        termItem(term, convertAll(term.children))
      ),
    },
  ],
  Term: (element, children) => [termItem(element, children)],
  Figure: (element, children) => {
    const caption = attribute(element, "caption");

    if (caption === undefined) return children;
    const kept = children.filter((child) => !placeholders.has(child));

    const note: Paragraph = {
      type: "paragraph",
      children: [{ type: "emphasis", children: [{ type: "text", value: `Figure: ${caption}` }] }],
    };

    return [...kept, note];
  },
} satisfies Record<string, Convert>;

const components = new Map<string, Convert>(Object.entries(handlers));

function asPhrasing(nodes: readonly RootContent[]): PhrasingContent[] {
  return nodes.flatMap((node) => {
    if (isPhrasing(node)) return [node];

    return node.type === "paragraph" ? node.children : [];
  });
}

function convertJsx(element: Jsx, convertAll: ConvertAll): RootContent[] {
  const name = element.name ?? "";
  const children = convertAll(element.children);
  const handler = components.get(name);

  if (handler) return handler(element, children, convertAll);
  // Lowercase names are HTML elements; capitalised ones are the docs' interactive figures.
  const component = /^[A-Z]/.test(name);

  if (!component || children.length > 0) return children;

  return placeholder(element);
}

/** The node converter for one document; `origin` prefixes site-relative links. */
function converter(origin: string): ConvertAll {
  const convert = (node: RootContent): RootContent[] => {
    if (dropped.has(node.type)) return [];

    if (node.type === "mdxJsxFlowElement" || node.type === "mdxJsxTextElement")
      return convertJsx(node, convertAll);

    const linked =
      (node.type === "link" || node.type === "image") && node.url.startsWith("/")
        ? { ...node, url: `${origin}${node.url}` }
        : node;

    if (!("children" in linked)) return [linked];

    // SAFETY: conversion maps each node to nodes allowed where it stood (flow for flow, inline for inline).
    return [{ ...linked, children: convertAll(linked.children) } as RootContent];
  };

  const convertAll: ConvertAll = (nodes) => nodes.flatMap(convert);

  return convertAll;
}

const parser = unified().use(remarkParse).use(remarkMdx).use(remarkGfm);

const printer = unified()
  .use(remarkStringify, {
    bullet: "-",
    emphasis: "_",
    strong: "*",
    fences: true,
    rule: "-",
    listItemIndent: "one",
  })
  .use(remarkGfm, { tablePipeAlign: false })
  .use(remarkMdx);

/** Converts one MDX document to Markdown. Throws when the MDX does not parse, as the site build would. */
export function mdxToMarkdown(source: string, options: MarkdownOptions): string {
  const tree = parser.parse(source);
  const root: Root = { type: "root", children: converter(options.origin)(tree.children) };

  return printer.stringify(root).trim();
}
