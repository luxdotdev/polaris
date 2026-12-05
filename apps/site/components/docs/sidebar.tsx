"use client";

import { usePathname } from "next/navigation";
import { Pixel } from "../pixel";
import { docGroups } from "./pages";

/** The docs' section nav. The current page gets a fill; Constellations keeps its feature mark (DESIGN.md, Feature marks). */
export function DocsSidebar({ onNavigate }: { readonly onNavigate?: () => void }) {
  const pathname = usePathname();

  return (
    <nav aria-label="Docs" className="flex flex-col gap-7">
      {docGroups.map((group) => (
        <div key={group.title} className="flex flex-col gap-0.5">
          <p className="text-site-kicker px-2.5 pb-2 text-[12px] leading-4 tracking-[0.04em] uppercase">
            {group.title}
          </p>
          <ul className="flex flex-col gap-0.5">
            {group.pages.map((page) => {
              const href = `/docs/${page.slug}`;
              const current = pathname === href;

              return (
                <li key={page.slug}>
                  <a
                    href={href}
                    onClick={onNavigate}
                    aria-current={current ? "page" : undefined}
                    className={`flex items-center gap-2 rounded-[6px] px-2.5 py-1.5 text-[14px] leading-5 transition-colors ${current ? "bg-docs-tab text-text-strong font-medium" : "text-site-link hover:text-text-strong"}`}
                  >
                    {page.slug === "constellations" ? (
                      <Pixel art="constellation" size={14} />
                    ) : null}
                    {page.title}
                  </a>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}
