"use client";

import { useId } from "react";
import { DocsSearch } from "./search";
import { DocsSidebar } from "./sidebar";

/** Below lg: the current section and page, a page menu, and search (Paper D3). */
export function DocsMobileBar({
  group,
  title,
}: {
  readonly group?: string;
  readonly title?: string;
}) {
  const id = useId();

  return (
    <div className="border-site-rule bg-site-bar sticky top-14 z-40 border-b md:top-[72px] lg:hidden">
      <div className="flex h-11 items-center gap-2 px-5 md:px-12">
        <button
          type="button"
          popoverTarget={id}
          className="flex min-w-0 grow items-center gap-2 text-left text-[13px] leading-[18px]"
        >
          {group ? <span className="text-site-kicker shrink-0">{group}</span> : null}
          {group ? (
            <span aria-hidden="true" className="text-site-kicker">
              ›
            </span>
          ) : null}
          <span className="text-text-strong truncate">{title ?? "Docs"}</span>
          <svg
            width="10"
            height="10"
            viewBox="0 0 10 10"
            fill="none"
            aria-hidden="true"
            className="text-site-link shrink-0"
          >
            <path
              d="M2 3.5l3 3 3-3"
              stroke="currentColor"
              strokeWidth="1.3"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
        <DocsSearch variant="icon" />
      </div>
      <div
        id={id}
        popover="auto"
        className="border-site-rule bg-site-ground text-site-copy docs-scroll inset-x-0 top-[100px] m-0 max-h-[calc(100dvh-100px)] w-full overflow-y-auto border-b px-3 py-5 md:top-[116px]"
      >
        <DocsSidebar onNavigate={() => document.getElementById(id)?.hidePopover()} />
      </div>
    </div>
  );
}
