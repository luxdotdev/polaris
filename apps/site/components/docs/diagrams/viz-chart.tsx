"use client";

import { useRef } from "react";
import {
  PV_BORDER_STRONG,
  PvBody,
  PvLegend,
  type PvMode,
  PvSlider,
  PvStat,
  PvStats,
  SERIES,
  useShared,
  useWidth,
} from "./viz-kit";

const BATCH = 50;

/** A batch also flushes once a second, so a slow queue still writes 60 times a minute. */
const FLUSHES_PER_MINUTE = 60;

/** Dollars per million writes, and minutes in a 30-day month. */
const PRICE = 1.25;

const MINUTES = 43_200;

const MAX_RATE = 5000;

const batched = (rate: number) => Math.max(rate / BATCH, Math.min(rate, FLUSHES_PER_MINUTE));

const cost = (writes: number) => (writes * MINUTES * PRICE) / 1_000_000;

const money = (dollars: number) =>
  dollars.toLocaleString("en-US", { style: "currency", currency: "USD" });

const count = (n: number) => Math.round(n).toLocaleString("en-US");

type Plot = { readonly width: number; readonly height: number };

const PAD = { left: 40, right: 8, top: 8, bottom: 22 } as const;

const Y_MAX = 300;

const x = (plot: Plot, rate: number) =>
  PAD.left + (rate / MAX_RATE) * (plot.width - PAD.left - PAD.right);

const y = (plot: Plot, dollars: number) =>
  PAD.top + (1 - dollars / Y_MAX) * (plot.height - PAD.top - PAD.bottom);

const RATES = Array.from({ length: 51 }, (_, i) => i * 100);

const path = (plot: Plot, writes: (rate: number) => number) =>
  RATES.map(
    (rate, i) => `${i === 0 ? "M" : "L"}${x(plot, rate)},${y(plot, cost(writes(rate)))}`
  ).join("");

const TICK = "fill-text-subtle font-mono text-[10px]";

function Axes({ plot }: { readonly plot: Plot }) {
  return (
    <>
      {[0, 100, 200, 300].map((dollars) => (
        <g key={dollars}>
          <line
            x1={PAD.left}
            x2={plot.width - PAD.right}
            y1={y(plot, dollars)}
            y2={y(plot, dollars)}
            className="stroke-hairline"
          />
          <text x={PAD.left - 8} y={y(plot, dollars) + 3} textAnchor="end" className={TICK}>
            ${dollars}
          </text>
        </g>
      ))}
      {[0, 1000, 2000, 3000, 4000, 5000].map((rate) => (
        <text key={rate} x={x(plot, rate)} y={plot.height - 6} textAnchor="middle" className={TICK}>
          {rate === 0 ? "0" : `${rate / 1000}k`}
        </text>
      ))}
    </>
  );
}

/** A 4px point in text-strong, ringed in the panel colour, where a line meets the marker. */
const Point = ({ cx, cy }: { readonly cx: number; readonly cy: number }) => (
  <circle cx={cx} cy={cy} r={4} className="fill-text-strong stroke-panel" strokeWidth={2} />
);

function CostChart({ rate, mode }: { readonly rate: number; readonly mode: PvMode }) {
  const box = useRef<HTMLDivElement>(null);
  const plot = { width: useWidth(box, 480), height: mode === "inline" ? 200 : 320 };
  const marker = x(plot, rate);

  return (
    <div ref={box} className="w-full" style={{ height: plot.height }}>
      <svg
        width={plot.width}
        height={plot.height}
        role="img"
        aria-label={`Monthly write cost by jobs per minute; at ${count(rate)} jobs a minute, ${money(cost(rate))} without batching and ${money(cost(batched(rate)))} with it`}
      >
        <Axes plot={plot} />
        <path d={path(plot, (r) => r)} fill="none" stroke={SERIES[0]} strokeWidth={2} />
        <path d={path(plot, batched)} fill="none" stroke={SERIES[1]} strokeWidth={2} />
        <line
          x1={marker}
          x2={marker}
          y1={PAD.top}
          y2={plot.height - PAD.bottom}
          stroke={PV_BORDER_STRONG}
          strokeDasharray="3 3"
        />
        <Point cx={marker} cy={y(plot, cost(rate))} />
        <Point cx={marker} cy={y(plot, cost(batched(rate)))} />
      </svg>
    </div>
  );
}

/** "How much would batching save?": a rate slider drives the headline figures and the chart. */
export function BatchingSavings({ mode }: { readonly mode: PvMode }) {
  const [rate, setRate] = useShared("batching.rate", 1200);
  const before = cost(rate);
  const after = cost(batched(rate));

  return (
    <PvBody mode={mode}>
      <PvStats>
        <PvStat label="Writes / min" value={count(batched(rate))} sub={`was ${count(rate)}`} />
        <PvStat label="Monthly cost" value={money(after)} sub={`was ${money(before)}`} />
        <PvStat label="Saved / month" value={money(before - after)} sub={`batches of ${BATCH}`} />
      </PvStats>
      <PvSlider
        label="Jobs per minute"
        value={rate}
        min={100}
        max={MAX_RATE}
        step={100}
        shown={count(rate)}
        onChange={setRate}
      />
      <div className="flex flex-col gap-2">
        <PvLegend
          items={[
            { label: "One write per job", color: SERIES[0] },
            { label: `Batches of ${BATCH}`, color: SERIES[1] },
          ]}
        />
        <CostChart rate={rate} mode={mode} />
      </div>
      <p className="text-text-subtle text-[12px] leading-4">
        Cost at {money(PRICE)} per million writes. A batch writes at {BATCH} jobs or once a second.
      </p>
    </PvBody>
  );
}
