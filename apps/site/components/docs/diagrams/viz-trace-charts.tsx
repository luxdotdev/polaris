"use client";

import { type KeyboardEvent, type PointerEvent, useRef } from "react";
import {
  BUCKETS,
  bucketLabel,
  clockAt,
  DEPLOY,
  HEAT,
  HEAT_MAX,
  type MinuteStats,
  MINUTES,
  ms,
  SERIES_BY_MINUTE,
} from "./viz-trace-data";
import { PV_BORDER_STRONG, type PvMode, SERIES, useWidth } from "./viz-kit";

type Plot = { readonly width: number; readonly height: number };

const PAD = { left: 44, right: 8, top: 10, bottom: 20 } as const;

/** The strip of request-count bars under the latency lines. */
const STRIP = 34;

const Y_MAX = 1400;

const TICK = "fill-text-subtle font-mono text-[10px]";

const xAt = (plot: Plot, minute: number) =>
  PAD.left + ((minute + 0.5) / MINUTES) * (plot.width - PAD.left - PAD.right);

const linesBottom = (plot: Plot) => plot.height - PAD.bottom - STRIP - 6;

const yAt = (plot: Plot, value: number) =>
  PAD.top + (1 - Math.min(value, Y_MAX) / Y_MAX) * (linesBottom(plot) - PAD.top);

const LINES = [
  { key: "p50", label: "p50", color: SERIES[0] },
  { key: "p95", label: "p95", color: SERIES[1] },
  { key: "p99", label: "p99", color: SERIES[2] },
] as const satisfies readonly {
  readonly key: keyof MinuteStats;
  readonly label: string;
  readonly color: string;
}[];

export const LATENCY_LEGEND = [
  ...LINES.map(({ label, color }) => ({ label, color })),
  { label: "requests / min", color: PV_BORDER_STRONG },
];

const linePath = (plot: Plot, key: "p50" | "p95" | "p99") =>
  SERIES_BY_MINUTE.map(
    (stats, i) => `${i === 0 ? "M" : "L"}${xAt(plot, stats.minute)},${yAt(plot, stats[key])}`
  ).join("");

function LatencyAxes({ plot }: { readonly plot: Plot }) {
  const deployX = xAt(plot, DEPLOY - 0.5);

  return (
    <>
      {[0, 500, 1000].map((value) => (
        <g key={value}>
          <line
            x1={PAD.left}
            x2={plot.width - PAD.right}
            y1={yAt(plot, value)}
            y2={yAt(plot, value)}
            className="stroke-hairline"
          />
          <text x={PAD.left - 6} y={yAt(plot, value) + 3} textAnchor="end" className={TICK}>
            {value === 0 ? "0" : ms(value)}
          </text>
        </g>
      ))}
      {[0, 15, 30, 45, 60].map((minute) => (
        <text
          key={minute}
          x={minute === MINUTES ? plot.width - PAD.right : xAt(plot, minute)}
          y={plot.height - 6}
          textAnchor={minute === MINUTES ? "end" : "middle"}
          className={TICK}
        >
          {minute === MINUTES ? "15:00" : clockAt(minute)}
        </text>
      ))}
      <line
        x1={deployX}
        x2={deployX}
        y1={PAD.top}
        y2={plot.height - PAD.bottom}
        stroke="var(--color-text-subtle)"
        strokeDasharray="2 3"
      />
      <text x={deployX + 5} y={PAD.top + 9} className={TICK}>
        deploy e40c7f2
      </text>
    </>
  );
}

function Throughput({ plot }: { readonly plot: Plot }) {
  const top = plot.height - PAD.bottom - STRIP;
  const width = Math.max(1, (plot.width - PAD.left - PAD.right) / MINUTES - 1.5);

  return (
    <g>
      {SERIES_BY_MINUTE.map((stats) => {
        const height = (stats.requests / 60) * STRIP;

        return (
          <rect
            key={stats.minute}
            x={xAt(plot, stats.minute) - width / 2}
            y={top + STRIP - height}
            width={width}
            height={height}
            rx={1}
            fill={PV_BORDER_STRONG}
          />
        );
      })}
    </g>
  );
}

/** Follows the pointer and the arrow keys: which minute the readout above the chart describes. */
function useScrub(plot: Plot, minute: number, onMinute: (minute: number) => void) {
  const pick = (event: PointerEvent<SVGSVGElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const share = (event.clientX - box.left - PAD.left) / (plot.width - PAD.left - PAD.right);
    onMinute(Math.max(0, Math.min(MINUTES - 1, Math.floor(share * MINUTES))));
  };

  const step = (event: KeyboardEvent<SVGSVGElement>) => {
    if (event.key === "ArrowLeft") onMinute(Math.max(0, minute - 1));

    if (event.key === "ArrowRight") onMinute(Math.min(MINUTES - 1, minute + 1));
  };

  return { onPointerMove: pick, onPointerDown: pick, onKeyDown: step };
}

/** p50, p95 and p99 per minute, the deploy marked, request counts underneath; a scrub marker. */
export function LatencyChart({
  mode,
  minute,
  onMinute,
}: {
  readonly mode: PvMode;
  readonly minute: number;
  readonly onMinute: (minute: number) => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const plot = { width: useWidth(box, 480), height: mode === "inline" ? 230 : 320 };
  const stats = SERIES_BY_MINUTE[minute];
  const handlers = useScrub(plot, minute, onMinute);

  if (stats === undefined) return null;
  const markerX = xAt(plot, minute);

  return (
    <div ref={box} className="w-full touch-none" style={{ height: plot.height }}>
      <svg
        width={plot.width}
        height={plot.height}
        role="img"
        tabIndex={0}
        aria-label={`Checkout latency by minute. At ${clockAt(minute)}: p50 ${ms(stats.p50)}, p95 ${ms(stats.p95)}, p99 ${ms(stats.p99)}, ${stats.requests} requests. Arrow keys move the marker.`}
        className="cursor-crosshair outline-none focus-visible:outline-2 focus-visible:outline-offset-2"
        style={{ outlineColor: "var(--color-text-strong)" }}
        {...handlers}
      >
        <LatencyAxes plot={plot} />
        <Throughput plot={plot} />
        {LINES.map((line) => (
          <path
            key={line.key}
            d={linePath(plot, line.key)}
            fill="none"
            stroke={line.color}
            strokeWidth={1.75}
            strokeLinejoin="round"
          />
        ))}
        <line
          x1={markerX}
          x2={markerX}
          y1={PAD.top}
          y2={plot.height - PAD.bottom}
          stroke={PV_BORDER_STRONG}
        />
        {LINES.map((line) => (
          <circle
            key={line.key}
            cx={markerX}
            cy={yAt(plot, stats[line.key])}
            r={3.5}
            fill={line.color}
            className="stroke-panel"
            strokeWidth={2}
          />
        ))}
      </svg>
    </div>
  );
}

/** One minute in numbers, above the chart: the value the marker sits on. */
export function Readout({ minute }: { readonly minute: number }) {
  const stats = SERIES_BY_MINUTE[minute];

  if (stats === undefined) return null;

  return (
    <p
      aria-live="polite"
      className="text-text-subtle flex flex-wrap gap-x-3 gap-y-0.5 font-mono text-[11px] leading-4 tabular-nums"
    >
      <span className="text-text-strong">{clockAt(minute)}</span>
      {LINES.map((line) => (
        <span key={line.key}>
          {line.label} <span className="text-text-default">{ms(stats[line.key])}</span>
        </span>
      ))}
      <span>
        <span className="text-text-default">{stats.requests}</span> req
      </span>
      <span>{minute < DEPLOY ? "before deploy" : "after deploy"}</span>
    </p>
  );
}

const HEAT_LABEL = 66;

/** Requests per minute by latency bucket: deeper cells hold more requests. */
export function LatencyHeatmap({ mode }: { readonly mode: PvMode }) {
  const box = useRef<HTMLDivElement>(null);
  const width = useWidth(box, 480);
  const rowHeight = mode === "inline" ? 16 : 22;
  const height = rowHeight * BUCKETS.length + 18;
  const cell = (width - HEAT_LABEL - PAD.right) / MINUTES;
  const deployX = HEAT_LABEL + DEPLOY * cell;

  return (
    <div ref={box} className="w-full" style={{ height }}>
      <svg
        width={width}
        height={height}
        role="img"
        aria-label="Requests per minute by latency bucket. Before the deploy almost every request is under 200 ms; after it, a second band forms between 500 ms and 1.5 s."
      >
        {BUCKETS.map((_, row) => {
          const y = (BUCKETS.length - 1 - row) * rowHeight;

          return (
            <g key={bucketLabel(row)}>
              <text x={HEAT_LABEL - 6} y={y + rowHeight / 2 + 3} textAnchor="end" className={TICK}>
                {bucketLabel(row)}
              </text>
              {HEAT.map((counts, minute) => {
                const count = counts[row] ?? 0;

                return (
                  <rect
                    key={minute}
                    x={HEAT_LABEL + minute * cell + 0.5}
                    y={y + 0.5}
                    width={Math.max(0.5, cell - 1)}
                    height={rowHeight - 1}
                    rx={1.5}
                    fill={count === 0 ? "transparent" : SERIES[0]}
                    fillOpacity={count === 0 ? 0 : 0.12 + 0.88 * Math.sqrt(count / HEAT_MAX)}
                  />
                );
              })}
            </g>
          );
        })}
        <line
          x1={deployX}
          x2={deployX}
          y1={0}
          y2={rowHeight * BUCKETS.length}
          stroke="var(--color-text-subtle)"
          strokeDasharray="2 3"
        />
        {[0, 15, 30, 45].map((minute) => (
          <text
            key={minute}
            x={HEAT_LABEL + (minute + 0.5) * cell}
            y={height - 4}
            textAnchor="middle"
            className={TICK}
          >
            {clockAt(minute)}
          </text>
        ))}
      </svg>
    </div>
  );
}
