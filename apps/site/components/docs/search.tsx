"use client";

import { useRouter } from "next/navigation";
import { type KeyboardEvent, useEffect, useMemo, useRef, useState } from "react";
import { type DocPage, docGroups } from "./pages";

type Result = DocPage & { readonly group: string };

const all: readonly Result[] = docGroups.flatMap((group) =>
  group.pages.map((page) => ({ ...page, group: group.title }))
);

/** Ranks a page for a query: a title match beats a keyword match, which beats a description match. */
export function rank(page: DocPage, query: string): number {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);

  if (words.length === 0) return 1;
  let score = 0;

  for (const word of words) {
    const title = page.title.toLowerCase();
    const keywords = (page.keywords ?? []).join(" ").toLowerCase();

    if (title.startsWith(word)) score += 8;
    else if (title.includes(word)) score += 5;
    else if (keywords.includes(word)) score += 3;
    else if (page.description.toLowerCase().includes(word)) score += 1;
    else return 0;
  }

  return score;
}

function SearchIcon({ size = 14 }: { readonly size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      className="shrink-0"
    >
      <circle cx="7" cy="7" r="5" stroke="currentColor" strokeWidth="1.5" />
      <path d="M11 11l3.5 3.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

/** Search across the docs' pages. ⌘K or / opens it anywhere on /docs. */
export function DocsSearch({ variant }: { readonly variant: "bar" | "hero" | "icon" }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);

  const results = useMemo(
    () =>
      all
        .flatMap((page) => {
          const score = rank(page, query);

          return score > 0 ? [{ page, score }] : [];
        })
        .sort((a, b) => b.score - a.score)
        .slice(0, 8)
        .map((entry) => entry.page),
    [query]
  );

  const open = () => {
    setQuery("");
    setCursor(0);
    dialog.current?.showModal();
    input.current?.focus();
  };

  useEffect(() => {
    // Only the nav's instance listens, so one key press opens one dialog.
    if (variant !== "bar") return;

    const onKey = (event: globalThis.KeyboardEvent) => {
      const typing = event.target instanceof HTMLElement && event.target.closest("input, textarea");

      if (
        (event.key === "k" && (event.metaKey || event.ctrlKey)) ||
        (event.key === "/" && !typing)
      ) {
        event.preventDefault();
        open();
      }
    };

    window.addEventListener("keydown", onKey);

    return () => window.removeEventListener("keydown", onKey);
  }, [variant]);

  const go = (page: Result | undefined) => {
    if (!page) return;
    dialog.current?.close();
    router.push(`/docs/${page.slug}`);
  };

  const onKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setCursor((c) => Math.min(results.length - 1, c + 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setCursor((c) => Math.max(0, c - 1));
    } else if (event.key === "Enter") {
      go(results[cursor]);
    }
  };

  const trigger = {
    bar: (
      <button
        type="button"
        onClick={open}
        className="border-site-field-border bg-site-field text-site-kicker hover:text-site-link flex h-8 w-48 items-center gap-2.5 rounded-[6px] border px-2.5 text-[14px] leading-5 transition-colors xl:w-72"
      >
        <SearchIcon />
        <span className="grow text-left">Search the docs</span>
        <kbd className="border-site-pill-border rounded-[4px] border px-1.5 font-mono text-[11px] leading-4">
          ⌘K
        </kbd>
      </button>
    ),
    hero: (
      <button
        type="button"
        onClick={open}
        className="border-site-field-border bg-site-card text-site-kicker hover:text-site-link flex h-12 w-full max-w-[560px] items-center gap-3 rounded-[10px] border px-4 text-[16px] leading-6 transition-colors"
      >
        <SearchIcon size={16} />
        <span className="grow text-left">Search for a view, a feature or a word</span>
        <kbd className="border-site-pill-border hidden rounded-[4px] border px-1.5 font-mono text-[12px] leading-4 md:inline">
          ⌘K
        </kbd>
      </button>
    ),
    icon: (
      <button
        type="button"
        onClick={open}
        aria-label="Search the docs"
        className="text-site-link flex size-10 items-center justify-center rounded-[6px]"
      >
        <SearchIcon size={18} />
      </button>
    ),
  }[variant];

  return (
    <>
      {trigger}
      <dialog
        ref={dialog}
        aria-label="Search the docs"
        onClick={(event) => {
          if (event.target === dialog.current) dialog.current.close();
        }}
        className="bg-site-card border-site-rule text-site-copy m-auto mt-[12vh] w-[calc(100%-32px)] max-w-[600px] rounded-[14px] border p-0 shadow-[var(--site-card-shadow)] backdrop:bg-[light-dark(#17181a33,#00000099)]"
      >
        <div className="border-site-rule flex items-center gap-3 border-b px-4">
          <span className="text-site-kicker">
            <SearchIcon size={16} />
          </span>
          <input
            ref={input}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setCursor(0);
            }}
            onKeyDown={onKey}
            placeholder="Search for a view, a feature or a word"
            aria-label="Search"
            className="text-text-strong placeholder:text-site-kicker h-14 grow bg-transparent text-[16px] outline-none"
          />
        </div>
        <ul className="docs-scroll max-h-[60vh] overflow-y-auto p-2">
          {results.length === 0 ? (
            <li className="text-site-muted px-3 py-6 text-center text-[14px]">
              No page matches “{query}”. Try one word, such as “approve” or “ssh”.
            </li>
          ) : (
            results.map((page, index) => (
              <li key={page.slug}>
                <button
                  type="button"
                  onMouseMove={() => setCursor(index)}
                  onClick={() => go(page)}
                  className={`flex w-full flex-col gap-0.5 rounded-[8px] px-3 py-2.5 text-left ${index === cursor ? "bg-docs-tab" : ""}`}
                >
                  <span className="flex items-baseline gap-2">
                    <span className="text-text-strong text-[15px] leading-[22px]">
                      {page.title}
                    </span>
                    <span className="text-site-kicker text-[12px] leading-4">{page.group}</span>
                  </span>
                  <span className="text-site-muted line-clamp-1 text-[13px] leading-5">
                    {page.description}
                  </span>
                </button>
              </li>
            ))
          )}
        </ul>
      </dialog>
    </>
  );
}
