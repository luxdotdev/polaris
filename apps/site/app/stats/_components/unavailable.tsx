import { UNAVAILABLE_MESSAGE } from "../../../lib/stats/export";

/** Every /stats view until the public gate opens: no figures, no tabs, no downloads. */
export function StatsUnavailable() {
  return (
    <section className="flex flex-col gap-5 pt-12 pb-24 lg:pt-20 lg:pb-32">
      <p className="text-site-kicker text-[13px] leading-4 tracking-[0.02em]">Stats</p>
      <h1 className="text-text-strong text-[36px] leading-[42px] font-medium tracking-[-0.02em] text-balance lg:text-[44px] lg:leading-[52px]">
        What agents run on Polaris.
      </h1>
      <p className="text-site-muted max-w-[720px] text-[17px] leading-[26px] text-pretty lg:text-[20px] lg:leading-[30px]">
        {UNAVAILABLE_MESSAGE}
      </p>
      <a
        href="/docs/product-telemetry"
        className="text-site-muted hover:text-text-strong self-start text-[14px] leading-5 underline-offset-2 transition-colors hover:underline"
      >
        How we collect this
      </a>
    </section>
  );
}
