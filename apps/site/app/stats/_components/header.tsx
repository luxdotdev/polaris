import type { ReactNode } from "react";
import { dayLabel } from "../../../lib/stats/format";
import { RangeControl } from "./range";
import { ViewTabs } from "./tabs";

/** A view's kicker, title and lede, then the views and the range (Paper T3, T3b). */
export function StatsHeader({
  through,
  sample,
  title,
  lede,
  display = false,
}: {
  readonly through: string;
  /** Synthetic fixtures are on show: say so above everything. */
  readonly sample: boolean;
  readonly title: string;
  readonly lede: string;
  /** The Models view's larger headline. */
  readonly display?: boolean;
}) {
  return (
    <header className="flex flex-col gap-5 pt-12 pb-8 lg:pt-20 lg:pb-10">
      {sample ? (
        <p
          role="note"
          className="text-text-strong self-start rounded-[6px] border border-[#BCD3FF40] px-3 py-1.5 text-[13px] leading-4"
        >
          Sample data. These figures are synthetic, not real usage.
        </p>
      ) : null}
      <p className="text-site-kicker flex items-center gap-3 text-[13px] leading-4 tracking-[0.02em]">
        <span>Stats — updated daily</span>
        <span aria-hidden className="bg-site-rule h-px w-12 shrink-0" />
        <span>Through {dayLabel(through, true)}</span>
      </p>
      <h1
        className={`text-text-strong font-medium tracking-[-0.02em] text-balance ${
          display
            ? "text-[40px] leading-[46px] lg:text-[64px] lg:leading-[68px]"
            : "text-[36px] leading-[42px] lg:text-[44px] lg:leading-[52px]"
        }`}
      >
        {title}
      </h1>
      <p className="text-site-muted max-w-[720px] text-[17px] leading-[26px] text-pretty lg:text-[20px] lg:leading-[30px]">
        {lede}
      </p>
      <div className="flex flex-col gap-5 pt-3 lg:flex-row lg:items-center lg:justify-between">
        <ViewTabs />
        <RangeControl />
      </div>
    </header>
  );
}

/** A titled panel (the mock's cards). */
export function Panel({
  title,
  caption,
  actions,
  children,
  className = "",
}: {
  readonly title: string;
  readonly caption?: string;
  readonly actions?: ReactNode;
  readonly children: ReactNode;
  readonly className?: string;
}) {
  return (
    <section
      aria-label={title}
      className={`flex flex-col gap-5 rounded-[12px] border border-[#BCD3FF1A] bg-[#BCD3FF0A] p-5 lg:p-8 ${className}`}
    >
      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <div className="flex flex-col gap-1">
          <h2 className="text-text-strong text-[15px] leading-[18px] font-medium">{title}</h2>
          {caption ? <p className="text-site-muted text-[13px] leading-4">{caption}</p> : null}
        </div>
        {actions ? <div className="flex flex-wrap gap-3">{actions}</div> : null}
      </div>
      {children}
    </section>
  );
}
