import type { MDXModule } from "mdx/types";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { DocsMobileBar } from "../../../components/docs/mobile-bar";
import { PageActions } from "../../../components/docs/page-actions";
import { OnThisPage } from "../../../components/docs/on-this-page";
import { docPages, findDoc } from "../../../components/docs/pages";
import { DocsSidebar } from "../../../components/docs/sidebar";
import { JsonLd } from "../../../components/json-ld";
import { links, site } from "../../../components/links";
import { docJsonLd } from "../../../lib/agents";
import { pageMetadata } from "../../../lib/agents/metadata";

type Params = { params: Promise<{ slug: string }> };

export function generateStaticParams() {
  return docPages.map((page) => ({ slug: page.slug }));
}

export const dynamicParams = false;

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const doc = findDoc((await params).slug);

  if (!doc) return {};

  return pageMetadata({
    title: `${doc.page.title} · ${site.name} docs`,
    socialTitle: doc.page.title,
    description: doc.page.description,
    path: `/docs/${doc.page.slug}`,
    markdownPath: `/docs/${doc.page.slug}.md`,
    type: "article",
  });
}

function PagerLink({
  label,
  page,
  align,
}: {
  readonly label: string;
  readonly page: { slug: string; title: string } | undefined;
  readonly align: "start" | "end";
}) {
  if (!page) return <span className="hidden grow basis-0 md:block" />;

  return (
    <a
      href={`/docs/${page.slug}`}
      className={`border-site-rule hover:border-site-pill-border flex grow basis-0 flex-col gap-1 rounded-[10px] border px-[18px] py-4 transition-colors ${align === "end" ? "items-end text-right" : ""}`}
    >
      <span className="text-site-kicker text-[13px] leading-[18px]">{label}</span>
      <span className="text-text-strong text-[16px] leading-6">{page.title}</span>
    </a>
  );
}

export default async function DocPage({ params }: Params) {
  const { slug } = await params;
  const doc = findDoc(slug);

  if (!doc) notFound();
  // SAFETY: every file in content/docs is MDX, which compiles to a module with the page as default.
  const { default: Content } = (await import(`../../../content/docs/${slug}.mdx`)) as MDXModule;
  const jsonLd = docJsonLd(slug);

  return (
    <>
      {jsonLd ? <JsonLd data={jsonLd} /> : null}
      <DocsMobileBar group={doc.group} title={doc.page.title} />
      <div className="mx-auto flex max-w-[1440px] gap-12 px-5 md:px-12 xl:gap-16">
        <aside
          aria-label="Docs pages"
          className="border-site-rule docs-scroll sticky top-[72px] hidden max-h-[calc(100dvh-72px)] w-60 shrink-0 overflow-y-auto border-r py-10 pr-6 lg:block"
        >
          <DocsSidebar />
        </aside>
        <main className="max-w-[720px] min-w-0 grow pt-8 pb-24 lg:pt-12">
          <div className="flex items-center justify-between gap-4">
            <p className="text-site-kicker hidden gap-2 text-[13px] leading-[18px] lg:flex">
              <span>{doc.group}</span>
              <span aria-hidden="true">/</span>
              <span className="text-site-link">{doc.page.title}</span>
            </p>
            <PageActions slug={slug} title={doc.page.title} />
          </div>
          <header className="mt-5 flex flex-col gap-3.5 lg:mt-6">
            <h1 className="text-text-strong text-[34px] leading-10 tracking-[-0.02em] text-balance lg:text-[44px] lg:leading-[50px]">
              {doc.page.title}
            </h1>
            <p className="text-site-muted text-[17px] leading-[26px] text-pretty lg:text-[19px] lg:leading-[29px]">
              {doc.page.description}
            </p>
          </header>
          <article className="mt-8 text-pretty">
            <Content />
          </article>
          <nav aria-label="Previous and next" className="mt-16 flex flex-col gap-4 md:flex-row">
            <PagerLink label="Previous" page={doc.previous} align="start" />
            <PagerLink label="Next" page={doc.next} align="end" />
          </nav>
        </main>
        <aside
          aria-label="On this page"
          className="sticky top-[72px] hidden h-fit w-52 shrink-0 py-14 xl:block"
        >
          <OnThisPage
            editHref={`${links.editDocs}/${slug}.mdx`}
            markdownHref={`/docs/${slug}.md`}
          />
        </aside>
      </div>
    </>
  );
}
