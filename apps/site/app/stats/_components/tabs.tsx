"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

export const VIEWS = [
  { href: "/stats", label: "Models" },
  { href: "/stats/labs", label: "Labs" },
  { href: "/stats/harnesses", label: "Harnesses" },
  { href: "/stats/about", label: "About this data" },
] as const;

/** The four views, one route each; the current one is underlined. */
export function ViewTabs() {
  const path = usePathname();

  return (
    <nav aria-label="Stats views" className="-mb-px overflow-x-auto">
      <ul className="border-site-rule flex gap-7 border-b">
        {VIEWS.map((view) => (
          <li key={view.href}>
            <Link
              href={view.href}
              aria-current={path === view.href ? "page" : undefined}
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
