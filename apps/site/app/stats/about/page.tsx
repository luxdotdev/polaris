import type { ReactNode } from "react";
import { publicStats } from "../../../lib/stats";
import { LICENSE } from "../../../lib/stats/export";
import { dayLabel } from "../../../lib/stats/format";
import { StatsUnavailable } from "../_components/unavailable";
import { StatsHeader } from "../_components/header";
import { VIEW_COPY, viewMetadata } from "../meta";

export const revalidate = 86_400;

export const generateMetadata = async () => viewMetadata("about", (await publicStats()).available);

const inline = "text-text-strong underline-offset-2 hover:underline";

function Section({ title, children }: { readonly title: string; readonly children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-text-strong text-[14px] leading-5 font-medium">{title}</h2>
      <div className="text-site-muted flex flex-col gap-3 text-[15px] leading-6 text-pretty">
        {children}
      </div>
    </section>
  );
}

/** About this data (Paper T3b): who's counted, how it's measured, what it can't show, rounding. */
export default async function AboutPage() {
  const stats = await publicStats();

  if (!stats.available) return <StatsUnavailable />;
  const { snapshot } = stats;
  const copy = VIEW_COPY.about;
  const floor = snapshot.floor;

  return (
    <>
      <StatsHeader
        through={snapshot.through}
        sample={snapshot.sample}
        title={copy.title}
        lede={copy.lede}
      />
      <div className="grid grid-cols-1 gap-x-12 gap-y-10 rounded-[12px] border border-[#BCD3FF1A] bg-[#BCD3FF0A] p-5 md:grid-cols-2 lg:p-8">
        <Section title="Who's counted">
          <p>
            Hosts on a released version that sent usage metrics that day. Hosts with DO_NOT_TRACK or
            POLARIS_TELEMETRY=0 set, telemetry turned off, CI and development builds are never
            counted. One-time backfill data isn&apos;t either.
          </p>
          <p>
            A host is one Daemon&apos;s random installation ID. An active host sent at least one
            report; Reach and Preference count the hosts that ran a Model that day.
          </p>
        </Section>
        <Section title="How it's measured">
          <p>
            Output tokens and Turns are totals as each Harness reports them, rolled up on the host
            each hour. Speed is the median across Turns of tokens per second and time to first
            token.
          </p>
          <p>
            Spend is those tokens at API list prices (fetched{" "}
            {dayLabel(snapshot.pricesFetchedAt.slice(0, 10), true)}), not what anyone paid: many
            people run on a subscription. Models with no public price add nothing to it.
          </p>
          <p>
            A lab is the company that made the Model, read from its ID. Constellations counts
            Constellation workers and Loop sweeps.
          </p>
        </Section>
        <Section title="What we can't show">
          <p>
            Where hosts are, or who runs them: Polaris drops IP addresses at the door and never
            collects accounts, names, prompts, code or paths. A Model, lab or Harness appears only
            once {floor} hosts used it that day (over the whole range, for the tables); the rest are
            grouped as Other.
          </p>
        </Section>
        <Section title="Rounding and downloads">
          <p>
            Shares round to one decimal; a share under 0.1% shows as &lt;0.1%. Figures refresh once
            a day, through the last full UTC day.
          </p>
          <p>
            Every range downloads as JSON or CSV under{" "}
            <a href={LICENSE.url} className={inline}>
              {LICENSE.name}
            </a>
            : credit &ldquo;Polaris usage statistics&rdquo; with a link to this page. Read{" "}
            <a href="/privacy" className={inline}>
              Privacy
            </a>{" "}
            for everything Polaris sends.
          </p>
        </Section>
      </div>
    </>
  );
}
