"use client";

import { cn } from "@polaris/ui";
import { LATENCY_LEGEND, LatencyChart, LatencyHeatmap, Readout } from "./viz-trace-charts";
import {
  DEPLOY,
  MINUTES,
  ms,
  type Span,
  TRACE_AFTER,
  TRACE_BEFORE,
  windowStats,
} from "./viz-trace-data";
import {
  PvBody,
  PvCard,
  PvLegend,
  type PvMode,
  PvStat,
  PvStats,
  PvTabs,
  SERIES,
  useShared,
} from "./viz-kit";

const BEFORE = windowStats(0, DEPLOY);

const AFTER = windowStats(DEPLOY, MINUTES);

const SERVICE_COLOR: Readonly<Record<Span["service"], string>> = {
  gateway: SERIES[0],
  orders: SERIES[1],
  postgres: SERIES[2],
  queue: SERIES[3],
};

const SERVICES = Object.entries(SERVICE_COLOR).map(([label, color]) => ({ label, color }));

/** Both traces share one scale, so the slow one reads as slow next to the fast one. */
const SCALE = 1000;

const TICKS = [0, 250, 500, 750, 1000] as const;

const TABS = [
  { value: "heat", label: "Distribution" },
  { value: "after", label: "Slow trace" },
  { value: "before", label: "Trace before" },
] as const;

type Tab = (typeof TABS)[number]["value"];

const TAB_ORDER: readonly Tab[] = TABS.map((tab) => tab.value);

const queriesIn = (spans: readonly Span[]) =>
  spans.filter((span) => span.service === "postgres").length;

function SpanRow({
  span,
  selected,
  onSelect,
}: {
  readonly span: Span;
  readonly selected: boolean;
  readonly onSelect: () => void;
}) {
  return (
    <li>
      <button
        type="button"
        aria-pressed={selected}
        onClick={onSelect}
        className={cn(
          "grid h-[22px] w-full cursor-pointer grid-cols-[minmax(0,38%)_minmax(0,1fr)] items-center gap-2 rounded-[4px] text-left",
          selected ? "bg-raised" : "hover:bg-fill-hover"
        )}
      >
        <span
          className={cn(
            "truncate font-mono text-[11px] leading-[14px]",
            selected ? "text-text-strong" : "text-text-default"
          )}
          style={{ paddingLeft: 4 + span.depth * 10 }}
        >
          {span.name}
        </span>
        <span className="relative h-full">
          <span className="absolute inset-y-0 right-11 left-0">
            <span
              className="absolute top-[5px] h-3 rounded-[2px]"
              style={{
                left: `${(span.start / SCALE) * 100}%`,
                width: `max(2px, ${(span.duration / SCALE) * 100}%)`,
                background: SERVICE_COLOR[span.service],
              }}
            />
            <span
              className="text-text-subtle absolute top-[3px] pl-1 font-mono text-[10px] leading-4 whitespace-nowrap"
              style={{ left: `${((span.start + span.duration) / SCALE) * 100}%` }}
            >
              {ms(span.duration)}
            </span>
          </span>
        </span>
      </button>
    </li>
  );
}

function Waterfall({
  spans,
  picked,
  onPick,
}: {
  readonly spans: readonly Span[];
  readonly picked: number;
  readonly onPick: (index: number) => void;
}) {
  const span = spans[Math.min(picked, spans.length - 1)];

  return (
    <div className="flex flex-col gap-2.5">
      <PvLegend items={SERVICES} />
      <div className="text-text-subtle grid grid-cols-[minmax(0,38%)_minmax(0,1fr)] gap-2 font-mono text-[10px] leading-3">
        <span className="pl-1">
          {spans.length} spans · {queriesIn(spans)} queries
        </span>
        <span className="relative">
          <span className="absolute inset-y-0 right-11 left-0">
            {TICKS.map((tick) => (
              <span
                key={tick}
                className="absolute whitespace-nowrap"
                style={{
                  left: `${(tick / SCALE) * 100}%`,
                  transform: tick === 0 ? undefined : "translateX(-50%)",
                }}
              >
                {tick === 0 ? "0" : ms(tick)}
              </span>
            ))}
          </span>
        </span>
      </div>
      <ol aria-label="Spans" className="m-0 flex list-none flex-col gap-px p-0">
        {spans.map((item, index) => (
          <SpanRow
            key={item.id}
            span={item}
            selected={item === span}
            onSelect={() => onPick(index)}
          />
        ))}
      </ol>
      {span === undefined ? null : (
        <PvCard>
          <p aria-live="polite" className="text-text-strong mb-1.5 font-medium">
            {span.name}
            <span className="text-text-subtle font-normal">
              {" "}
              · {span.service} · {ms(span.duration)} at +{ms(span.start)}
            </span>
          </p>
          <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 font-mono text-[11px] leading-4">
            {span.attributes.map(([key, value]) => (
              <div key={key} className="contents">
                <dt className="text-text-subtle">{key}</dt>
                <dd className="text-text-default m-0 [overflow-wrap:anywhere]">{value}</dd>
              </div>
            ))}
          </dl>
        </PvCard>
      )}
    </div>
  );
}

/** "Why did checkout get slow?": an hour of traces around a deploy, then one slow trace span by span. */
export function CheckoutTraces({ mode }: { readonly mode: PvMode }) {
  const [minute, setMinute] = useShared("traces.minute", 38);
  const [tabIndex, setTab] = useShared("traces.tab", 1);
  const [picked, setPicked] = useShared("traces.span", 4);
  const tab = TAB_ORDER[tabIndex] ?? "heat";
  const spans = tab === "before" ? TRACE_BEFORE : TRACE_AFTER;

  return (
    <PvBody mode={mode}>
      <PvStats>
        <PvStat
          label="p95 checkout"
          value={ms(AFTER.p95)}
          sub={`was ${ms(BEFORE.p95)} · ${(BEFORE.count + AFTER.count).toLocaleString("en-US")} traces`}
        />
        <PvStat label="p50 checkout" value={ms(AFTER.p50)} sub={`was ${ms(BEFORE.p50)}`} />
        <PvStat
          label="Queries / request"
          value={`${queriesIn(TRACE_AFTER)}`}
          sub={`was ${queriesIn(TRACE_BEFORE)}, at 12 items`}
        />
      </PvStats>
      <div className="flex flex-col gap-2">
        <PvLegend items={LATENCY_LEGEND} />
        <Readout minute={minute} />
        <LatencyChart mode={mode} minute={minute} onMinute={setMinute} />
      </div>
      <PvTabs<Tab>
        label="Detail"
        tabs={TABS}
        value={tab}
        onChange={(value) => setTab(TAB_ORDER.indexOf(value))}
      />
      {tab === "heat" ? (
        <div className="flex flex-col gap-2">
          <p className="text-text-subtle text-[12px] leading-4">
            Requests per minute by latency, in ms. A deeper cell holds more requests.
          </p>
          <LatencyHeatmap mode={mode} />
        </div>
      ) : (
        <Waterfall spans={spans} picked={picked} onPick={setPicked} />
      )}
    </PvBody>
  );
}
