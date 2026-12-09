import type { Viewport } from "next";
import type { ReactNode } from "react";
import { Footer } from "../../components/footer";
import { Nav } from "../../components/nav";
import { publicStats } from "../../lib/stats";
import { LICENSE } from "../../lib/stats/export";
import { DownloadLinks, RangeProvider } from "./_components/range";
import "./stats.css";

export const viewport: Viewport = { colorScheme: "dark", themeColor: "#0a0d1a" };

const link = "text-site-muted hover:text-text-strong text-[13px] leading-4 transition-colors";

/** /stats is dark whatever the system appearance (DESIGN.md, T3); the range is shared by every view. */
export default async function StatsLayout({ children }: { readonly children: ReactNode }) {
  const { available } = await publicStats();

  return (
    <div className="stats-dark bg-site-ground text-site-copy min-h-screen">
      <Nav />
      <RangeProvider base="/stats" exports={available}>
        <main className="mx-auto flex max-w-[1440px] flex-col gap-5 px-5 pb-12 md:px-12 xl:px-[120px]">
          {children}
        </main>
        {available ? (
          <div className="border-site-rule mx-auto flex max-w-[1440px] flex-col gap-4 border-t px-5 pt-8 pb-14 md:px-12 lg:flex-row lg:items-center lg:justify-between xl:px-[120px]">
            <p className="text-site-kicker text-[13px] leading-4">
              Data is{" "}
              <a
                href={LICENSE.url}
                className="hover:text-text-strong underline-offset-2 transition-colors hover:underline"
              >
                {LICENSE.name}
              </a>
              . Hosts with DO_NOT_TRACK or telemetry turned off aren&apos;t counted.
            </p>
            <div className="flex flex-wrap gap-6">
              <a href="/docs/product-telemetry" className={link}>
                How we collect this
              </a>
              <DownloadLinks />
            </div>
          </div>
        ) : null}
      </RangeProvider>
      <Footer />
    </div>
  );
}
