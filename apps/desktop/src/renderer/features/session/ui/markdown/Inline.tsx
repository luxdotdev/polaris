/**
 * One line of an agent's Markdown inside a control (an answer's button): code, bold, italics and
 * strikes only. A link keeps its words, since a button can't hold one; anything that isn't one
 * plain paragraph ("1. Keep it") shows as written.
 */
import type { Schema } from "hast-util-sanitize";
import { type ComponentProps, useMemo } from "react";
import { type Components, processHtml, toReact } from "./words/Markup.tsx";
import { renderHtml } from "./words/render.ts";

const INLINE: Schema = { tagNames: ["p", "code", "strong", "em", "del"], attributes: {} };

const COMPONENTS: Components = {
  // Tinted from the text, so it reads on a filled answer too.
  code: ({ children }: ComponentProps<"code">) => (
    <code className="rounded-[4px] bg-current/10 px-1 font-mono text-[0.92em]">{children}</code>
  ),
  strong: ({ children }: ComponentProps<"strong">) => (
    <strong className="font-semibold">{children}</strong>
  ),
};

const Inline = ({ text }: { readonly text: string }) =>
  useMemo(() => {
    const { children } = processHtml(renderHtml(text, { html: false, math: false }), {
      schema: INLINE,
    });

    const [only, ...more] = children.filter((n) => n.type !== "text" || n.value.trim() !== "");

    if (only?.type !== "element" || only.tagName !== "p" || more.length > 0) return text;

    return toReact({ type: "root", children: only.children }, COMPONENTS);
  }, [text]);

export default Inline;
