import type { ReactNode } from "react";
import { LICENSE } from "../../../lib/stats/export";
import { dayLabel } from "../../../lib/stats/format";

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
export function AboutView({
  pricesFetchedAt,
  floor,
}: {
  readonly pricesFetchedAt: string;
  /** The floor the public page applies, which this copy describes. */
  readonly floor: number;
}) {
  return (
    <div className="grid grid-cols-1 gap-x-12 gap-y-10 rounded-[12px] border border-[#BCD3FF1A] bg-[#BCD3FF0A] p-5 md:grid-cols-2 lg:p-8">
      <Section title="Who's counted">
        <p>
          Hosts on a released version that sent usage metrics that day. Hosts with DO_NOT_TRACK or
          POLARIS_TELEMETRY=0 set, telemetry turned off, CI and development builds are never
          counted. One-time backfill data isn&apos;t either.
        </p>
        <p>
          A host is one Daemon&apos;s random installation ID. It counts toward the naming floor
          seven UTC days after registration and after reports arrive on three distinct UTC days.
          Reach and Preference count the hosts that ran a Model that day. Mix figures count one
          entry per host per day.
        </p>
      </Section>
      <Section title="How it's measured">
        <p>
          Output tokens and Turns are totals as each Harness reports them, rolled up on the host
          each hour. Speed is the median across Turns of tokens per second and time to first token.
        </p>
        <p>
          Spend is those tokens at API list prices (fetched{" "}
          {dayLabel(pricesFetchedAt.slice(0, 10), true)}), not what anyone paid: many people run on
          a subscription. Models with no public price add nothing to it.
        </p>
        <p>
          A lab is the company that made the Model, read from its ID. Constellations counts
          Constellation workers and Loop sweeps.
        </p>
      </Section>
      <Section title="What we can't show">
        <p>
          Where hosts are, or who runs them: Polaris drops IP addresses at the door and never
          collects accounts, names, prompts, code or paths. A Model, lab, harness or other group
          needs {floor} eligible hosts on the same day to be named. Usage below the daily floor goes
          into Other before days are combined in the range tables.
        </p>
      </Section>
      <Section title="Rounding and downloads">
        <p>
          Shares round to one decimal; a share under 0.1% shows as &lt;0.1%. Figures refresh once a
          day, through the last full UTC day.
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
  );
}
