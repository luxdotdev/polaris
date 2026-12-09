"use client";

import { dayLabel, percent } from "../../../lib/stats/format";
import type { Arrival, ShareRow } from "../../../lib/stats/types";
import { assignColours, OTHER, OTHER_COLOUR } from "./colors";

export type Metric = "outputTokens" | "turns" | "spendUsd";

export interface Series {
  readonly group: string;
  readonly name: string;
  readonly colour: string;
  readonly share: number;
}

export interface ShareModel {
  readonly days: ReadonlyArray<string>;
  /** Bottom to top; Other last. */
  readonly series: ReadonlyArray<Series>;
  /** Per day, per series: that day's share. */
  readonly shares: ReadonlyArray<ReadonlyArray<number>>;
}

const totalsBy = (
  rows: ReadonlyArray<ShareRow>,
  metric: Metric,
  keyOf: (row: ShareRow) => string
) => {
  const totals = new Map<string, number>();

  for (const row of rows) totals.set(keyOf(row), (totals.get(keyOf(row)) ?? 0) + row[metric]);

  return totals;
};

/** Groups without a colour join Other, so each band on the chart is one named group. */
export const shareModel = (
  rows: ReadonlyArray<ShareRow>,
  days: ReadonlyArray<string>,
  metric: Metric,
  nameOf: (group: string) => string,
  huesOf: (group: string) => ReadonlyArray<string>
): ShareModel => {
  const inRange = new Set(days);
  const visible = rows.filter((row) => inRange.has(row.day));
  const ranked = [...totalsBy(visible, metric, (row) => row.group)].sort((a, b) => b[1] - a[1]);

  const colours = assignColours(
    ranked.map(([group]) => group),
    huesOf
  );

  const bandOf = (group: string) => (colours.has(group) ? group : OTHER);
  const total = ranked.reduce((sum, [, value]) => sum + value, 0);
  const bandTotals = totalsBy(visible, metric, (row) => bandOf(row.group));

  const order = [...bandTotals.keys()].sort(
    (a, b) =>
      Number(a === OTHER) - Number(b === OTHER) ||
      (bandTotals.get(b) ?? 0) - (bandTotals.get(a) ?? 0)
  );

  const daily = totalsBy(visible, metric, (row) => `${row.day}|${bandOf(row.group)}`);
  const dayTotals = totalsBy(visible, metric, (row) => row.day);

  return {
    days,
    series: order.map((group) => ({
      group,
      name: nameOf(group),
      colour: colours.get(group) ?? OTHER_COLOUR,
      share: total === 0 ? 0 : (bandTotals.get(group) ?? 0) / total,
    })),
    shares: days.map((day) => {
      const dayTotal = dayTotals.get(day) ?? 0;

      return order.map((group) =>
        dayTotal === 0 ? 0 : (daily.get(`${day}|${group}`) ?? 0) / dayTotal
      );
    }),
  };
};

export function Legend({ series }: { readonly series: ReadonlyArray<Series> }) {
  return (
    <ul className="flex flex-wrap gap-x-5 gap-y-2">
      {series.map((item) => (
        <li key={item.group} className="flex items-center gap-1.5">
          <span
            aria-hidden
            className="size-2 shrink-0 rounded-[2px]"
            style={{ background: item.colour }}
          />
          <span className="text-site-muted text-[13px] leading-4">
            {item.name} · {percent(item.share)}
          </span>
        </li>
      ))}
    </ul>
  );
}

const tickDays = (days: ReadonlyArray<string>): ReadonlyArray<number> => {
  if (days.length <= 1) return [0];
  const step = (days.length - 1) / 4;

  return [0, 1, 2, 3, 4].map((i) => Math.round(i * step));
};

function Axis({ days }: { readonly days: ReadonlyArray<string> }) {
  return (
    <div aria-hidden className="text-site-kicker flex justify-between pt-3 text-[12px] leading-4">
      {tickDays(days).map((index) => (
        <span key={index}>{dayLabel(days[index] ?? "")}</span>
      ))}
    </div>
  );
}

function Bars({ model }: { readonly model: ShareModel }) {
  const gap = model.days.length > 45 ? "gap-px" : "gap-[3px]";

  return (
    <div className={`flex h-full items-stretch ${gap}`}>
      {model.days.map((day, d) => (
        <div key={day} className="flex min-w-0 flex-1 flex-col-reverse gap-px">
          {model.series.map((item, s) => {
            const share = model.shares[d]?.[s] ?? 0;

            return share === 0 ? null : (
              <div
                key={item.group}
                title={`${dayLabel(day)} · ${item.name} ${percent(share)}`}
                style={{ height: `${share * 100}%`, background: item.colour }}
              />
            );
          })}
        </div>
      ))}
    </div>
  );
}

function Lines({ model }: { readonly model: ShareModel }) {
  const x = (d: number) => (model.days.length <= 1 ? 0 : (d / (model.days.length - 1)) * 100);

  return (
    <svg
      viewBox="0 0 100 100"
      preserveAspectRatio="none"
      className="h-full w-full overflow-visible"
    >
      {[0, 25, 50, 75, 100].map((y) => (
        <line
          key={y}
          x1="0"
          x2="100"
          y1={y}
          y2={y}
          stroke="#BCD3FF14"
          vectorEffect="non-scaling-stroke"
        />
      ))}
      {model.series.map((item, s) => (
        <polyline
          key={item.group}
          fill="none"
          stroke={item.colour}
          strokeWidth="2"
          vectorEffect="non-scaling-stroke"
          points={model.days
            .map((_, d) => `${x(d)},${100 - (model.shares[d]?.[s] ?? 0) * 100}`)
            .join(" ")}
        />
      ))}
    </svg>
  );
}

function Annotation({
  arrival,
  model,
}: {
  readonly arrival: Arrival & { label: string };
  readonly model: ShareModel;
}) {
  const index = model.days.indexOf(arrival.day);

  if (index < 0) return null;
  const left = `${((index + 0.5) / model.days.length) * 100}%`;

  return (
    <div className="pointer-events-none absolute inset-y-0" style={{ left }}>
      <div className="absolute inset-y-0 border-l border-dashed border-[#BCD3FFB3]" />
      <div className="absolute top-2 left-1 rounded-[6px] border border-[#BCD3FF40] bg-[#0A0D1A] px-2 py-1 text-[12px] leading-4 whitespace-nowrap text-[#BCD3FF]">
        {dayLabel(arrival.day)} · {arrival.label}
      </div>
    </div>
  );
}

/** Daily shares as stacked bars or lines, with dated arrivals over the bars. */
export function ShareChart({
  model,
  mode = "stacked",
  arrivals = [],
  label,
}: {
  readonly model: ShareModel;
  readonly mode?: "stacked" | "lines";
  readonly arrivals?: ReadonlyArray<Arrival & { label: string }>;
  readonly label: string;
}) {
  const summary = model.series.map((item) => `${item.name} ${percent(item.share)}`).join(", ");

  return (
    <figure aria-label={`${label}: ${summary}`} className="flex flex-col">
      <div className="relative h-[200px] lg:h-[260px]">
        {mode === "stacked" ? <Bars model={model} /> : <Lines model={model} />}
        {arrivals.map((arrival) => (
          <Annotation key={arrival.group} arrival={arrival} model={model} />
        ))}
      </div>
      <Axis days={model.days} />
    </figure>
  );
}
