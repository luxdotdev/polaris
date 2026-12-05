import type { Metadata } from "next";
import type { ReactNode } from "react";
import { pageMetadata } from "../lib/agents/metadata";
import { Footer } from "./footer";
import { site } from "./links";
import { Nav } from "./nav";
import { findSitePage, type SitePage as Page } from "./site-pages";

/** The metadata of /about, /contact or /privacy. */
export function sitePageMetadata(slug: Page["slug"]): Metadata {
  // SAFETY: slug is typed to the registry's slugs, so the page exists.
  const page = findSitePage(slug)!;

  return pageMetadata({
    title: `${page.title} · ${site.name}`,
    socialTitle: page.title,
    description: page.description,
    path: `/${slug}`,
    markdownPath: `/${slug}.md`,
  });
}

/** A page outside the docs: the site's nav, a title and lede like a docs page, the MDX body, the footer. */
export function SitePage({
  slug,
  children,
}: {
  readonly slug: Page["slug"];
  readonly children: ReactNode;
}) {
  // SAFETY: slug is typed to the registry's slugs, so the page exists.
  const page = findSitePage(slug)!;

  return (
    <>
      <Nav />
      <main className="mx-auto max-w-[720px] px-5 pt-10 pb-24 md:px-0 lg:pt-16">
        <header className="flex flex-col gap-3.5">
          <h1 className="text-text-strong text-[34px] leading-10 tracking-[-0.02em] text-balance lg:text-[44px] lg:leading-[50px]">
            {page.title}
          </h1>
          <p className="text-site-muted text-[17px] leading-[26px] text-pretty lg:text-[19px] lg:leading-[29px]">
            {page.description}
          </p>
        </header>
        <article className="mt-8 text-pretty">{children}</article>
      </main>
      <Footer />
    </>
  );
}
