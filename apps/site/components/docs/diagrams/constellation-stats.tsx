"use client";

import { cn, hueVar, SegmentedControl, washVar } from "@polaris/ui";
import { type ReactNode, useState } from "react";
import { ConstellationMark, InstrumentFigure } from "./instrument";

type Measure = "cost" | "tokens";

/** Empty cells, as the app's meters draw them. */
const TRACK = "light-dark(#0000000f, #ffffff12)";

const CELL = 2;

const PITCH = 3;

const CLAUDE = hueVar("claude");

const CODEX = hueVar("codex");

/** Sample numbers: a lead on Claude Code, workers on Codex. */
const spend = {
  cost: {
    primary: "$48.20",
    unit: null,
    caption: "Cost · estimated at API prices",
    secondary: "112.4M tokens · 3h 12m wall clock",
  },
  tokens: {
    primary: "112.4M",
    unit: "tokens",
    caption: "Tokens · input, cache and output",
    secondary: "$48.20 · 3h 12m wall clock",
  },
} as const;

const roles = [
  { key: "lead", label: "Lead", share: 0.22, cost: "$10.60", tokens: "21.8M tokens", fill: CLAUDE },
  {
    key: "workers",
    label: "Workers",
    share: 0.78,
    cost: "$37.60",
    tokens: "90.6M tokens",
    fill: CODEX,
  },
] as const;

const tasks = [
  { id: "B1", title: "API endpoints", share: 1, cost: "$11.40", tokens: "26.9M" },
  { id: "A1", title: "Schema migration", share: 0.71, cost: "$8.10", tokens: "19.3M" },
  { id: "B2", title: "Settings UI", share: 0.6, cost: "$6.85", tokens: "16.0M" },
  { id: "C1", title: "Billing emails", share: 0.38, cost: "$4.30", tokens: "10.4M" },
  { id: "C2", title: "Docs page", share: 0.25, cost: "$2.85", tokens: "6.9M" },
] as const;

const time = [
  { key: "working", label: "Working", text: "6h 40m", share: 0.74, fill: CODEX, half: false },
  { key: "idle", label: "Idle", text: "1h 5m", share: 0.12, fill: CODEX, half: true },
  {
    key: "slot",
    label: "Waiting for a slot",
    text: "52m",
    share: 0.1,
    fill: "var(--color-text-faint)",
    half: false,
  },
  {
    key: "lease",
    label: "Waiting on a lease",
    text: "22m",
    share: 0.04,
    fill: "var(--color-text-faint)",
    half: true,
  },
] as const;

/** Cells per part by largest remainder, every part with a share keeping one. */
function allocate(shares: readonly number[], cells: number): number[] {
  const raw = shares.map((s) => s * cells);
  const out = raw.map((r) => Math.max(1, Math.floor(r)));

  const order = raw
    .map((r, i) => ({ i, rest: r - Math.floor(r) }))
    .toSorted((a, b) => b.rest - a.rest);

  let left = cells - out.reduce((a, b) => a + b, 0);

  for (const { i } of order) {
    if (left <= 0) break;
    out[i] = (out[i] ?? 0) + 1;
    left -= 1;
  }

  return out;
}

type Part = {
  readonly key: string;
  readonly share: number;
  readonly fill: string;
  readonly half?: boolean;
};

/** A whole as 2px cells split by share; the SVG scales with its well. */
function CellBar({
  parts,
  label,
  height = 10,
}: {
  readonly parts: readonly Part[];
  readonly label: string;
  readonly height?: number;
}) {
  const width = 330;
  const cells = Math.floor((width + 1) / PITCH);

  const counts = allocate(
    parts.map((p) => p.share),
    cells
  );

  const starts = counts.map((_, i) => counts.slice(0, i).reduce((a, b) => a + b, 0));
  const at = counts.reduce((a, b) => a + b, 0);

  return (
    <svg
      role="img"
      aria-label={label}
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      className="pixelated block h-auto w-full [shape-rendering:crispEdges]"
      style={{ height }}
    >
      {parts.map((p, pi) => {
        const from = starts[pi] ?? 0;

        return Array.from({ length: counts[pi] ?? 0 }, (_, k) => (
          <rect
            key={`${p.key}${k}`}
            x={(from + k) * PITCH}
            width={CELL}
            height={height}
            style={{ fill: p.fill, opacity: p.half === true ? 0.55 : 1 }}
          />
        ));
      })}
      {Array.from({ length: Math.max(0, cells - at) }, (_, k) => (
        <rect
          key={`t${k}`}
          x={(at + k) * PITCH}
          width={CELL}
          height={height}
          style={{ fill: TRACK }}
        />
      ))}
    </svg>
  );
}

/** A ruler of ticks, every fifth taller, lit to `share`; the last lit tick is the marker. */
function TickRuler({ share, fill }: { readonly share: number; readonly fill: string }) {
  const ticks = 20;
  const lit = Math.max(1, Math.round(share * ticks));

  return (
    <svg
      aria-hidden="true"
      width={78}
      height={14}
      viewBox="0 0 78 14"
      className="pixelated block shrink-0 [shape-rendering:crispEdges]"
    >
      {Array.from({ length: ticks }, (_, i) => {
        const marker = i === lit - 1;
        const h = marker ? 14 : i % 5 === 0 ? 10 : 6;
        const paint = i < lit ? fill : TRACK;

        return (
          <rect
            key={i}
            x={i * 4}
            y={marker ? 0 : 12 - h}
            width={CELL}
            height={h}
            style={{ fill: marker ? "var(--color-text-strong)" : paint }}
          />
        );
      })}
    </svg>
  );
}

const Mono = ({
  children,
  className,
}: {
  readonly children: ReactNode;
  readonly className?: string;
}) => (
  <span className={cn("text-text-subtle tabular font-mono text-[11px] leading-4", className)}>
    {children}
  </span>
);

function Part({
  title,
  aside,
  children,
}: {
  readonly title: string;
  readonly aside: string;
  readonly children: ReactNode;
}) {
  return (
    <section className="border-hairline flex flex-col gap-2.5 border-t border-dashed px-3.5 py-3 first:border-t-0">
      <h3 className="flex items-baseline justify-between gap-3">
        <span className="text-label text-text-strong">{title}</span>
        <Mono className="truncate">{aside}</Mono>
      </h3>
      {children}
    </section>
  );
}

const Swatch = ({ fill, half = false }: { readonly fill: string; readonly half?: boolean }) => (
  <span
    aria-hidden="true"
    className="size-2 shrink-0 rounded-[1px]"
    style={{ background: fill, opacity: half ? 0.55 : 1 }}
  />
);

function Headline({ measure }: { readonly measure: Measure }) {
  const h = spend[measure];

  return (
    <section className="relative flex flex-col gap-3 px-3.5 pt-3 pb-3.5">
      <span
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 h-24 [mask-image:linear-gradient(to_bottom,black,transparent)] bg-cover bg-top opacity-40"
        style={{ backgroundImage: washVar("codex") }}
      />
      <div className="relative flex flex-col gap-1">
        <span className="text-caption text-text-subtle">{h.caption}</span>
        <span className="flex items-baseline gap-1.5">
          <span className="text-text-strong tabular text-[34px] leading-[38px] font-normal tracking-[-0.02em]">
            {h.primary}
          </span>
          {h.unit === null ? null : (
            <span className="text-heading-sm text-text-subtle font-normal">{h.unit}</span>
          )}
        </span>
        <Mono>{h.secondary}</Mono>
      </div>
      <CellBar
        height={12}
        label="By role: lead 22%, workers 78%"
        parts={roles.map((r) => ({ key: r.key, share: r.share, fill: r.fill }))}
      />
      <div className="grid grid-cols-2 gap-x-4">
        {roles.map((r) => (
          <div key={r.key} className="flex min-w-0 flex-col">
            <span className="text-caption text-text-subtle flex items-center gap-1.5">
              <Swatch fill={r.fill} />
              {r.label}
              <Mono className="text-text-subtle">{Math.round(r.share * 100)}%</Mono>
            </span>
            <span className="text-body text-text-strong tabular truncate">
              {measure === "cost" ? r.cost : r.tokens}
            </span>
            <Mono className="text-text-subtle truncate">
              {measure === "cost" ? r.tokens : r.cost}
            </Mono>
          </div>
        ))}
      </div>
    </section>
  );
}

function Costliest({ measure }: { readonly measure: Measure }) {
  return (
    <Part title="Costliest tasks" aside={measure === "cost" ? "by cost" : "by tokens"}>
      <div className="flex flex-col gap-1.5">
        {tasks.map((t) => (
          <div key={t.id} className="text-body flex items-center gap-2.5">
            <Mono className="w-7 shrink-0">{t.id}</Mono>
            <span className="text-text-default min-w-0 flex-1 truncate">{t.title}</span>
            <TickRuler share={t.share} fill={CODEX} />
            <span className="text-text-strong tabular w-14 shrink-0 text-right">
              {measure === "cost" ? t.cost : t.tokens}
            </span>
          </div>
        ))}
      </div>
    </Part>
  );
}

const Fact = ({ label, value }: { readonly label: string; readonly value: string }) => (
  <div className="text-body flex items-baseline justify-between gap-3">
    <span className="text-text-subtle shrink-0">{label}</span>
    <span className="text-text-strong tabular truncate text-right">{value}</span>
  </div>
);

function Workers() {
  return (
    <Part title="Workers" aside="6h 40m working in 3h 12m">
      <CellBar
        label="Workers' time: working 6h 40m, idle 1h 5m, waiting for a slot 52m, waiting on a lease 22m"
        parts={time}
      />
      <div className="flex flex-col gap-0.5">
        {time.map((s) => (
          <div key={s.key} className="flex items-center gap-2">
            <Swatch fill={s.fill} half={s.half} />
            <span className="min-w-0 flex-1">
              <Fact label={s.label} value={s.text} />
            </span>
            <Mono className="w-8 shrink-0 text-right">{Math.round(s.share * 100)}%</Mono>
          </div>
        ))}
      </div>
    </Part>
  );
}

const CLAIMS = 9;

const FIRST_TIME = 7;

function Review() {
  return (
    <Part title="Review" aside="78% first time">
      <div
        role="img"
        aria-label={`${FIRST_TIME} of ${CLAIMS} tasks accepted first time`}
        className="flex flex-wrap gap-[3px]"
      >
        {Array.from({ length: CLAIMS }, (_, i) => (
          <span
            key={i}
            className={cn(
              "size-3 rounded-[2px]",
              i < FIRST_TIME ? "bg-accepted" : "border-text-faint border border-dashed"
            )}
          />
        ))}
      </div>
      <span className="text-caption text-text-subtle">
        {FIRST_TIME} of {CLAIMS} tasks accepted first time
      </span>
      <div className="flex flex-col gap-0.5">
        <Fact label="Claim to review" value="4m median · 6m mean" />
        <Fact label="Sent back" value="1 sent back · 1 merge conflict" />
      </div>
    </Part>
  );
}

/** The Constellation tab's Stats card, with sample numbers; Cost and Tokens switch the measure. */
export function ConstellationStats() {
  const [measure, setMeasure] = useState<Measure>("cost");

  return (
    <InstrumentFigure
      label="The stats card of a constellation"
      className="mx-auto max-w-[460px]"
      header={{
        mark: <ConstellationMark size={14} />,
        title: "Add billing settings",
        control: (
          <SegmentedControl
            variant="well"
            aria-label="Measure spend in"
            value={measure}
            onValueChange={setMeasure}
            options={[
              { value: "cost", label: "Cost" },
              { value: "tokens", label: "Tokens" },
            ]}
          />
        ),
      }}
      wells={[
        <div key="spend" className="flex flex-col">
          <Headline measure={measure} />
          <Costliest measure={measure} />
        </div>,
        <div key="work" className="flex flex-col">
          <Workers />
          <Review />
        </div>,
      ]}
      footer={{ status: "As of 16:42 · revision 37" }}
    />
  );
}
