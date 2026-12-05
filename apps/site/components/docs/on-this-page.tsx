"use client";

import { useEffect, useState } from "react";
import { GitHubIcon } from "../icons";

type Heading = { readonly id: string; readonly text: string };

/** The page's h2s, read from the rendered article; the one nearest the top of the window is marked. */
export function OnThisPage({
  editHref,
  markdownHref,
}: {
  readonly editHref: string;
  /** The page as Markdown, for pasting into an agent. */
  readonly markdownHref: string;
}) {
  const [headings, setHeadings] = useState<readonly Heading[]>([]);
  const [active, setActive] = useState("");

  useEffect(() => {
    const nodes = [...document.querySelectorAll<HTMLElement>("article h2[data-toc]")];

    const frame = requestAnimationFrame(() =>
      setHeadings(nodes.map((node) => ({ id: node.id, text: node.textContent ?? "" })))
    );

    const observer = new IntersectionObserver(
      (entries) => {
        const first = entries.find((entry) => entry.isIntersecting);

        if (first) setActive(first.target.id);
      },
      { rootMargin: "-96px 0px -70% 0px" }
    );

    for (const node of nodes) observer.observe(node);

    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, []);

  return (
    <div className="flex flex-col gap-2.5">
      {headings.length > 0 ? (
        <>
          <p className="text-site-kicker pb-1 text-[12px] leading-4 tracking-[0.04em] uppercase">
            On this page
          </p>
          <ul className="flex flex-col gap-2.5">
            {headings.map((heading) => (
              <li key={heading.id}>
                <a
                  href={`#${heading.id}`}
                  className={`block border-l pl-3 text-[13px] leading-[18px] transition-colors ${heading.id === active ? "border-text-strong text-text-strong" : "border-site-rule text-site-muted hover:text-text-strong"}`}
                >
                  {heading.text}
                </a>
              </li>
            ))}
          </ul>
        </>
      ) : null}
      <a
        href={editHref}
        className="text-site-kicker hover:text-text-strong mt-5 flex items-center gap-1.5 text-[13px] leading-[18px] transition-colors"
      >
        <GitHubIcon size={14} />
        Edit this page
      </a>
      <a
        href={markdownHref}
        type="text/markdown"
        className="text-site-kicker hover:text-text-strong flex items-center gap-1.5 text-[13px] leading-[18px] transition-colors"
      >
        <span aria-hidden="true" className="w-3.5 text-center font-mono text-[11px] leading-none">
          md
        </span>
        View as Markdown
      </a>
    </div>
  );
}
