import type { Metadata } from "next";
import { SessionStates } from "../../components/docs/diagrams/machines";
import { DocsMobileBar } from "../../components/docs/mobile-bar";
import { docGroups, docPages } from "../../components/docs/pages";
import { DocsSearch } from "../../components/docs/search";
import { Pixel } from "../../components/pixel";
import { SectionHeader, container } from "../../components/section-header";
import { site } from "../../components/links";
import { pageMetadata } from "../../lib/agents/metadata";

export const metadata: Metadata = pageMetadata({
  title: `Docs · ${site.name}`,
  socialTitle: `${site.name} docs`,
  description:
    "How to run agents on your machines with Polaris, see what each one is doing, and review their work before it lands.",
  path: "/docs",
  markdownPath: "/docs.md",
});

const start = [
  { slug: "tour", time: "6 min read" },
  { slug: "install", time: "5 min" },
  { slug: "first-session", time: "10 min" },
] as const;

/** The docs home (Paper D4): search, three pages to start with, one idea to learn first, and every page. */
export default function DocsHome() {
  return (
    <>
      <DocsMobileBar />
      <main>
        <section className="flex flex-col items-center gap-5 bg-[radial-gradient(ellipse_50%_70%_at_50%_0%,var(--color-docs-glow)_0%,transparent_100%)] px-5 pt-16 pb-14 text-center md:pt-24 md:pb-[72px]">
          <Pixel art="star" size={32} />
          <h1 className="text-text-strong text-[40px] leading-[46px] tracking-[-0.02em] text-balance md:text-[56px] md:leading-[62px]">
            Learn Polaris
          </h1>
          <p className="text-site-muted max-w-[620px] text-[17px] leading-[26px] text-pretty md:text-[20px] md:leading-[30px]">
            How to run agents on your machines, see what each one is doing, and review their work
            before it lands.
          </p>
          <div className="mt-3 flex w-full justify-center">
            <DocsSearch variant="hero" />
          </div>
        </section>

        <section className={`${container} flex flex-col gap-6 pb-[72px]`}>
          <SectionHeader label="01 — Start here" />
          <div className="grid gap-4 md:grid-cols-3 md:gap-5">
            {start.map(({ slug, time }) => {
              const page = docPages.find((p) => p.slug === slug);

              if (!page) return null;

              return (
                <a
                  key={slug}
                  href={`/docs/${slug}`}
                  className="bg-site-card border-site-rule hover:border-site-pill-border flex flex-col gap-2.5 rounded-[14px] border p-6 transition-colors"
                >
                  <span className="text-site-kicker font-mono text-[12px] leading-4">{time}</span>
                  <span className="text-text-strong text-[20px] leading-7">{page.title}</span>
                  <span className="text-site-muted text-[15px] leading-6">{page.description}</span>
                </a>
              );
            })}
          </div>
        </section>

        <section className={`${container} flex flex-col gap-8 pb-[72px]`}>
          <SectionHeader label="02 — One idea to learn first" />
          <div className="flex flex-col gap-2 lg:flex-row lg:gap-16">
            <div className="flex flex-col gap-4 lg:w-[400px] lg:shrink-0 lg:pt-8">
              <h2 className="text-text-strong text-[28px] leading-[34px] tracking-[-0.02em] text-balance lg:text-[36px] lg:leading-[42px]">
                Every agent session is in one state.
              </h2>
              <p className="text-site-muted text-[17px] leading-[27px] text-pretty">
                The sidebar shows the state of each agent session. Only Working moves. Only Needs
                You has a colour, and it sorts to the top. Choose a state to see what it means and
                what you can do.
              </p>
              <a
                href="/docs/session-states"
                className="text-text-strong text-[15px] leading-6 underline decoration-1 underline-offset-[3px]"
              >
                Read about agent session states
              </a>
            </div>
            <div className="min-w-0 grow">
              <SessionStates />
            </div>
          </div>
        </section>

        <section className={`${container} flex flex-col gap-8 pb-24`}>
          <SectionHeader label="03 — Everything else" />
          <div className="grid gap-10 sm:grid-cols-2 lg:grid-cols-4">
            {docGroups.map((group) => (
              <div key={group.title} className="flex flex-col gap-3">
                <h2 className="text-text-strong text-[16px] leading-6 font-medium">
                  {group.title}
                </h2>
                <ul className="flex flex-col gap-3">
                  {group.pages.map((page) => (
                    <li key={page.slug}>
                      <a
                        href={`/docs/${page.slug}`}
                        className="text-site-link hover:text-text-strong flex items-center gap-2 text-[15px] leading-[22px] transition-colors"
                      >
                        {page.slug === "constellations" ? (
                          <Pixel art="constellation" size={14} />
                        ) : null}
                        {page.title}
                      </a>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </section>
      </main>
    </>
  );
}
