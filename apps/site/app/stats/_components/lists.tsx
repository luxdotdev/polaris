import { percent } from "../../../lib/stats/format";
import { OTHER_COLOUR } from "./colors";

export interface ListItem {
  readonly key: string;
  readonly name: string;
  readonly share: number;
  readonly colour: string;
}

/** Labelled bars against a full-width track, one per group (Reach, Preference). */
export function ShareBars({ items }: { readonly items: ReadonlyArray<ListItem> }) {
  return (
    <ul className="flex flex-col gap-3">
      {items.map((item) => (
        <li key={item.key} className="flex items-center gap-3">
          <span className="text-text-strong w-28 shrink-0 truncate text-[13px] leading-4 lg:w-30">
            {item.name}
          </span>
          <span aria-hidden className="h-1.5 grow rounded-[3px] bg-[#BCD3FF14]">
            <span
              className="block h-1.5 rounded-[3px]"
              style={{ width: `${item.share * 100}%`, background: item.colour }}
            />
          </span>
          <span className="text-site-muted w-12 shrink-0 text-right font-mono text-[12px] leading-4 tabular-nums">
            {percent(item.share)}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** One mix: a split bar, then each bucket's share (Harness, Host OS, Performance class). */
export function MixCard({
  title,
  items,
}: {
  readonly title: string;
  readonly items: ReadonlyArray<ListItem>;
}) {
  return (
    <section
      aria-label={title}
      className="flex flex-1 flex-col gap-3.5 rounded-[12px] border border-[#BCD3FF1A] bg-[#BCD3FF0A] px-7 py-6"
    >
      <h2 className="text-text-strong text-[15px] leading-[18px] font-medium">{title}</h2>
      <div aria-hidden className="flex h-2 shrink-0 gap-0.5 overflow-hidden rounded-[4px]">
        {items.map((item) => (
          <span
            key={item.key}
            style={{ width: `${item.share * 100}%`, background: item.colour || OTHER_COLOUR }}
          />
        ))}
      </div>
      <ul className="flex flex-col gap-2">
        {items.map((item) => (
          <li key={item.key} className="flex justify-between gap-3">
            <span className="text-site-muted text-[13px] leading-4">{item.name}</span>
            <span className="text-site-muted font-mono text-[12px] leading-4 tabular-nums">
              {percent(item.share)}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** A headline figure with its comparison line. */
export function Figure({
  label,
  value,
  note,
}: {
  readonly label: string;
  readonly value: string;
  readonly note: string;
}) {
  return (
    <div className="flex flex-col gap-2 rounded-[12px] border border-[#BCD3FF1A] bg-[#BCD3FF0A] px-6 py-5">
      <dt className="text-site-kicker text-[13px] leading-4">{label}</dt>
      <dd className="text-text-strong text-[28px] leading-9 font-medium tracking-[-0.02em] tabular-nums lg:text-[32px] lg:leading-10">
        {value}
      </dd>
      <dd className="text-site-muted text-[13px] leading-4">{note}</dd>
    </div>
  );
}
