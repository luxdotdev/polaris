"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useStatsBase } from "./range";

/** Each view's path under the mount point. */
export const VIEWS = [
  { path: "", label: "Models" },
  { path: "/labs", label: "Labs" },
  { path: "/harnesses", label: "Harnesses" },
  { path: "/about", label: "About this data" },
] as const;

/** The four views, one route each; the current one is underlined. */
export function ViewTabs() {
  const path = usePathname();
  const base = useStatsBase();

  return (
    <nav aria-label="Stats views" className="-mb-px overflow-x-auto">
      <ul className="border-site-rule flex gap-7 border-b">
        {VIEWS.map((view) => (
          <li key={view.path}>
            <Link
              href={`${base}${view.path}`}
              aria-current={path === `${base}${view.path}` ? "page" : undefined}
              className="text-site-muted hover:text-text-strong aria-[current=page]:text-text-strong block border-b border-transparent pb-2.5 text-[14px] leading-[18px] whitespace-nowrap transition-colors aria-[current=page]:border-[#F4F5F7]"
            >
              {view.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
