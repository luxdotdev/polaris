"use client";

/**
 * The Traces view's waterfall and span panel (features/traces/ui/waterfall, SpanPanel.tsx): rows
 * with a tree gutter, bars in their service's hue, error spans in critical, the selected span's fields.
 */
import { cn, Kicker } from "@polaris/ui";
import type { Trace, TraceSpan } from "./traces-data";

/** The five series hues by first appearance (traces/model/waterfall/focus.ts). */
const HUES = [
  "var(--color-context-tools)",
  "var(--color-context-system)",
  "var(--color-context-mcp)",
  "var(--color-context-skills)",
  "var(--color-context-memory)",
] as const;

const ERROR_HUE = "var(--color-severity-critical)";

export function durationLabel(ms: number) {
  if (ms < 10) return `${Math.round(ms * 10) / 10} ms`;

  return ms < 999.5 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}

export const shortHex = (id: string) => `${id.slice(0, 4)}…${id.slice(-4)}`;

export function services(trace: Trace) {
  return [...new Set(trace.spans.map((s) => s.service))];
}

/** A parent's badge: how many spans sit under it, repeats counted each. */
function descendants(spans: readonly TraceSpan[], index: number) {
  const depth = spans[index]?.depth ?? 0;
  let count = 0;

  for (const span of spans.slice(index + 1)) {
    if (span.depth <= depth) break;
    count += span.repeat ?? 1;
  }

  return count;
}

function Gutter({
  count,
  repeat,
  hue,
}: {
  readonly count: number;
  readonly repeat?: number | undefined;
  readonly hue: string;
}) {
  if (repeat !== undefined)
    return <span className="text-micro text-git-modified-text tabular font-mono">×{repeat}</span>;

  if (count > 0)
    return (
      <span className="text-micro text-text-subtle border-hairline tabular rounded-[4px] border px-1 font-mono">
        {count}
      </span>
    );

  return <span className="size-1.5 shrink-0" style={{ background: hue }} />;
}

function SpanRow({
  trace,
  index,
  selected,
  onSelect,
}: {
  readonly trace: Trace;
  readonly index: number;
  readonly selected: boolean;
  readonly onSelect: () => void;
}) {
  const span = trace.spans[index];
  const total = trace.spans[0]?.ms ?? 1;

  if (span === undefined) return null;
  const order = services(trace).indexOf(span.service);
  const hue = span.error === undefined ? (HUES[order] ?? "var(--color-text-subtle)") : ERROR_HUE;
  const parent = trace.spans.findLast((s, i) => i < index && s.depth < span.depth);
  const showService = parent === undefined || parent.service !== span.service;

  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onSelect}
      className={cn(
        "focus-visible:ring-starlight flex min-h-7 w-full cursor-default items-center gap-2 px-3 py-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset",
        selected ? "bg-fill-selected" : "hover:bg-fill-hover"
      )}
    >
      <span
        className="flex w-[62%] min-w-0 items-center gap-1.5"
        style={{ paddingLeft: span.depth * 10 }}
      >
        <span className="flex w-7 shrink-0 justify-center">
          <Gutter count={descendants(trace.spans, index)} repeat={span.repeat} hue={hue} />
        </span>
        <span
          className={cn(
            "text-code-inline min-w-0 font-mono [overflow-wrap:anywhere]",
            span.error === undefined ? "text-text-default" : "text-severity-critical-text"
          )}
        >
          {span.name}
          {span.error === undefined ? null : <span className="text-micro"> error</span>}
          {showService ? <span className="text-text-subtle"> {span.service}</span> : null}
        </span>
      </span>
      <span className="relative h-2.5 flex-1">
        <span
          className="absolute top-0 h-2.5 rounded-[2px]"
          style={{
            left: `${(span.at / total) * 100}%`,
            width: `max(2px, ${(span.ms / total) * 100}%)`,
            background: hue,
            opacity: selected ? 1 : 0.65,
          }}
        />
      </span>
      <span className="text-micro text-text-subtle tabular w-12 shrink-0 text-right font-mono">
        {durationLabel(span.ms)}
      </span>
    </button>
  );
}

export function Waterfall({
  trace,
  selected,
  onSelect,
}: {
  readonly trace: Trace;
  readonly selected: string;
  readonly onSelect: (id: string) => void;
}) {
  const total = trace.spans[0]?.ms ?? 0;
  const depth = Math.max(...trace.spans.map((s) => s.depth)) + 1;

  return (
    <div className="flex min-w-0 flex-1 flex-col">
      <div className="text-micro text-text-subtle flex h-7 items-center justify-between px-3 font-mono">
        <span>
          <span className="font-medium tracking-[0.06em]">START</span> {trace.start}
        </span>
        <span className="tabular">{durationLabel(total)}</span>
      </div>
      <div className="border-hairline flex flex-col border-y py-1">
        {trace.spans.map((span, index) => (
          <SpanRow
            key={span.id}
            trace={trace}
            index={index}
            selected={span.id === selected}
            onSelect={() => onSelect(span.id)}
          />
        ))}
      </div>
      <div className="text-micro text-text-subtle h-7 px-3 pt-1.5 font-mono">
        <span className="font-medium tracking-[0.06em]">ENDED</span> · {trace.spanCount} spans ·
        depth {depth}
      </div>
    </div>
  );
}

const fileOf = (span: TraceSpan) => {
  const file = span.attributes.find(([k]) => k === "code.file.path")?.[1];
  const line = span.attributes.find(([k]) => k === "code.line.number")?.[1];

  return file === undefined ? null : `${file.slice(file.lastIndexOf("/") + 1)}:${line ?? ""}`;
};

function FieldGroup({
  name,
  fields,
}: {
  readonly name: string;
  readonly fields: readonly (readonly [string, string])[];
}) {
  if (fields.length === 0) return null;

  return (
    <div className="flex flex-col gap-1 px-4 py-2">
      <Kicker>{name}</Kicker>
      {fields.map(([key, value]) => (
        <div key={key} className="text-code-inline flex flex-wrap gap-x-3 font-mono">
          <span className="text-text-subtle w-36 shrink-0">{key}</span>
          <span className="text-text-default min-w-0 flex-1 [overflow-wrap:anywhere]">{value}</span>
        </div>
      ))}
    </div>
  );
}

export function SpanPanel({ trace, span }: { readonly trace: Trace; readonly span: TraceSpan }) {
  const turn = trace.turnNumber === null ? "between turns" : String(trace.turnNumber);
  const isDb = span.attributes.some(([k]) => k === "db.system.name");
  const file = fileOf(span);

  return (
    <aside
      aria-label="Span"
      className="border-hairline flex min-w-0 flex-col border-t @[900px]:w-[300px] @[900px]:shrink-0 @[900px]:border-t-0 @[900px]:border-l"
    >
      <div className="flex flex-col gap-1 px-4 pt-3 pb-2">
        <Kicker>SPAN · {shortHex(span.id)}</Kicker>
        <span
          className={cn(
            "text-label font-mono font-medium [overflow-wrap:anywhere]",
            span.error === undefined ? "text-text-strong" : "text-severity-critical-text"
          )}
        >
          {span.name}
        </span>
        <span className="text-code-inline text-text-subtle font-mono">
          {span.service} · {span.kind} · {durationLabel(span.ms)}
        </span>
        {span.error === undefined ? null : (
          <span className="text-caption text-severity-critical-text">{span.error}</span>
        )}
        <span className="text-caption text-text-subtle flex gap-3 empty:hidden">
          {isDb ? <span className="text-text-default">Open in Data</span> : null}
          {file === null ? null : <span className="font-mono">{file}</span>}
        </span>
      </div>
      <div className="border-hairline text-caption flex h-8 items-center gap-4 border-y px-4">
        <span className="text-text-strong py-2 font-medium shadow-[inset_0_-1px_0_var(--color-text-default)]">
          Fields
        </span>
        <span className="text-text-subtle">Logs</span>
        <span className="text-text-subtle">Events</span>
        <span className="text-text-subtle">Links</span>
      </div>
      <FieldGroup name="attributes" fields={span.attributes} />
      <FieldGroup
        name="polaris"
        fields={[
          ["agent session", "Fix overdue totals"],
          ["turn", turn],
        ]}
      />
    </aside>
  );
}
