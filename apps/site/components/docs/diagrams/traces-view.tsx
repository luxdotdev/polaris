"use client";

/**
 * The Traces view (⌘5; apps/desktop features/traces): traces under turn kickers, the trace bar
 * with ⌘L, the waterfall and the span panel. Picking a trace or a span updates the panel.
 */
import { cn, Kbd, Kicker, PixelCheckIcon, SegmentedControl } from "@polaris/ui";
import { useState } from "react";
import { ModeFrame, SidebarHeader, StatusBar } from "./mode-frame";
import { type Trace, TRACES } from "./traces-data";
import { durationLabel, services, shortHex, SpanPanel, Waterfall } from "./traces-waterfall";

const turns = [...new Set(TRACES.map((t) => t.turn))];

function TraceRow({
  trace,
  selected,
  onSelect,
}: {
  readonly trace: Trace;
  readonly selected: boolean;
  readonly onSelect: () => void;
}) {
  const root = trace.spans[0];
  const failed = trace.spans.some((s) => s.error !== undefined);

  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onSelect}
      className={cn(
        "focus-visible:ring-starlight flex min-h-7 w-full cursor-default items-center gap-2 rounded-[8px] px-2 text-left outline-none focus-visible:ring-2",
        selected ? "bg-fill-selected" : "hover:bg-fill-hover"
      )}
    >
      <span className="flex w-3 shrink-0 justify-center">
        {failed ? (
          <span className="bg-severity-critical size-2 rounded-[1px]" />
        ) : (
          <span className="bg-text-faint size-1.5 rounded-full" />
        )}
      </span>
      <span
        className={cn(
          "text-code-inline min-w-0 flex-1 font-mono [overflow-wrap:anywhere]",
          failed ? "text-severity-critical-text" : "text-text-default"
        )}
      >
        {root?.name}
        {failed ? <span className="text-micro"> error</span> : null}
      </span>
      <span className="text-micro text-text-subtle tabular w-10 shrink-0 text-right font-mono">
        {durationLabel(root?.ms ?? 0)}
      </span>
    </button>
  );
}

function TraceBar({ trace, onAdd }: { readonly trace: Trace; readonly onAdd: () => void }) {
  const root = trace.spans[0];
  const count = services(trace).length;

  const facts = [
    root?.service,
    durationLabel(root?.ms ?? 0),
    `${trace.spanCount} spans`,
    `${count} ${count === 1 ? "service" : "services"}`,
    shortHex(trace.id),
  ];

  return (
    <div className="bg-well ring-hairline mx-2 mt-2 flex min-h-[34px] flex-wrap items-center gap-x-2.5 gap-y-1 rounded-[8px] px-3 py-1 ring-1 ring-inset">
      <Kicker>TRACE</Kicker>
      <span className="text-code-inline text-text-default min-w-[11rem] flex-1 font-mono">
        <span className="text-text-strong font-medium">{root?.name}</span> · {facts.join(" · ")}
      </span>
      <button
        type="button"
        onClick={onAdd}
        className="text-caption text-text-default hover:text-text-strong focus-visible:outline-starlight flex cursor-default items-center gap-1.5 rounded-[6px] px-1 focus-visible:outline-2"
      >
        Add to agent session <Kbd variant="plain">⌘L</Kbd>
      </button>
    </div>
  );
}

export function TracesView() {
  const [traceId, setTraceId] = useState(TRACES[1]?.id ?? "");
  const trace = TRACES.find((t) => t.id === traceId) ?? TRACES[0];
  const [spanId, setSpanId] = useState(trace?.spans.at(-1)?.id ?? "");
  const [added, setAdded] = useState<string | null>(null);

  if (trace === undefined) return null;
  const span = trace.spans.find((s) => s.id === spanId) ?? trace.spans[0];

  const pickTrace = (next: Trace) => {
    setTraceId(next.id);
    setSpanId(next.spans.find((s) => s.error !== undefined)?.id ?? next.spans[0]?.id ?? "");
    setAdded(null);
  };

  return (
    <ModeFrame
      label="The Traces view: traces by turn, a waterfall and a span"
      mode="Traces"
      sidebar={
        <>
          <SidebarHeader />
          <SegmentedControl
            className="pointer-events-none"
            aria-label="Traces or profiles"
            variant="fill"
            value="traces"
            onValueChange={() => undefined}
            options={[
              { value: "traces", label: "Traces" },
              { value: "profiles", label: "Profiles" },
            ]}
          />
          <div className="flex flex-col gap-2">
            {turns.map((turn) => (
              <div key={turn} className="flex flex-col">
                <Kicker className="px-2 pb-1">{turn}</Kicker>
                {TRACES.flatMap((t) =>
                  t.turn === turn
                    ? [
                        <TraceRow
                          key={t.id}
                          trace={t}
                          selected={t.id === trace.id}
                          onSelect={() => pickTrace(t)}
                        />,
                      ]
                    : []
                )}
              </div>
            ))}
          </div>
        </>
      }
    >
      <TraceBar trace={trace} onAdd={() => setAdded(span === undefined ? "trace" : "span")} />
      <div aria-live="polite" className="px-2 empty:hidden">
        {added === null ? null : (
          <div className="bg-raised border-hairline mt-2 flex items-start gap-2.5 rounded-[10px] border px-3 py-2.5">
            <PixelCheckIcon size={16} className="text-starlight mt-0.5 shrink-0" />
            <span className="flex flex-col">
              <span className="text-label text-text-strong">
                Added the {added} to Fix overdue totals
              </span>
              <span className="text-caption text-text-subtle">
                It&apos;s in the composer; nothing is sent yet.
              </span>
            </span>
          </div>
        )}
      </div>
      <div className="mt-2 flex min-w-0 flex-col @[900px]:flex-row">
        <Waterfall trace={trace} selected={span?.id ?? ""} onSelect={setSpanId} />
        {span === undefined ? null : <SpanPanel trace={trace} span={span} />}
      </div>
      <StatusBar>Receiving on 127.0.0.1:4319</StatusBar>
    </ModeFrame>
  );
}
