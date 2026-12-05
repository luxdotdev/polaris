/**
 * The data and trace tools' rows (`mcp/tools/data.ts`, `traces.ts`): what was read or written
 * and how much came back, never the query ids, trace ids or tables of the reply.
 */
import { Predicate } from "effect";
import type { DataInput, TracesInput } from "./inputs.ts";
import type { ToolResult } from "./result.ts";
import type { Built, Head, Segment } from "./types.ts";
import { clip, count } from "./words.ts";

type Verbs = Head["verbs"];

/** A row whose foot says nothing past its caption: the reply's ids stay in Show raw. */
export const row = (
  verbs: Verbs,
  subject: Segment | null,
  detail: ReadonlyArray<Segment> = [],
  caption: string | null = null
): Built => ({ head: { verbs, subject, detail, caption }, well: null, links: [], reply: null });

const mono = (text: string | undefined): Segment | null =>
  text === undefined || text === "" ? null : { text, mono: true };

/** A data call waiting on the user, or let through to run again (`dataFormat.ts`). */
const approvalCaption = (summary: string) => {
  if (summary.startsWith("Waiting for the user to approve")) return "waiting for your approval";

  if (summary.startsWith("Approved;")) return "approved, runs on the next call";

  return null;
};

const ROWS = /^(\d+) rows? · (\d+) ms/;

const WROTE = /^Wrote (\d+) rows?/;

const SOURCES = /^(\d+) data sources? /;

export const dataSources = (result: ToolResult | null): Built => {
  const n = SOURCES.exec(result?.summary ?? "")?.[1];

  return row(
    ["Listing data sources", "Listed data sources", "list data sources"],
    null,
    [],
    n === undefined ? null : count(Number(n), "data source")
  );
};

export const describe = ({ source, table }: typeof DataInput.Type, result: ToolResult | null) =>
  row(
    ["Describing", "Described", "describe"],
    mono(table ?? source),
    table === undefined || source === undefined ? [] : [{ text: `in ${source}` }],
    approvalCaption(result?.summary ?? "")
  );

export const query = ({ source, sql }: typeof DataInput.Type, result: ToolResult | null) => {
  const summary = result?.summary ?? "";
  const rows = ROWS.exec(summary);

  return row(
    ["Querying", "Queried", "query"],
    mono(source),
    sql === undefined
      ? []
      : [{ text: clip(sql.replace(/\s+/g, " "), 80), mono: true, tone: "faint" }],
    rows === null ? approvalCaption(summary) : `${count(Number(rows[1]), "row")} · ${rows[2]} ms`
  );
};

export const execute = (
  { source, sql, reason }: typeof DataInput.Type,
  result: ToolResult | null
) => {
  const summary = result?.summary ?? "";
  const wrote = WROTE.exec(summary)?.[1];

  return {
    ...row(
      ["Writing to", "Wrote to", "write to"],
      mono(source),
      reason === undefined ? [] : [{ text: clip(reason) }],
      wrote === undefined ? approvalCaption(summary) : `${count(Number(wrote), "row")} changed`
    ),
    well:
      sql === undefined
        ? null
        : {
            kind: "fields",
            text: reason ?? null,
            rows: [{ label: "SQL", value: [{ text: sql, mono: true }] }],
            checks: [],
          },
  } satisfies Built;
};

/** A trace or span id short, as the row names it. */
const shortId = (id: string | undefined) => mono(id?.slice(0, 8));

const TRACE_COUNT = /· (\d+) traces/;

const SPAN_COUNT = /· (\d+) spans/;

const filters = ({
  route,
  service,
  status,
  turn,
}: typeof TracesInput.Type): ReadonlyArray<Segment> =>
  [
    route === undefined ? null : { text: route, mono: true },
    service === undefined ? null : { text: `in ${service}` },
    status === "error" ? { text: "errors only" } : null,
    turn === undefined
      ? null
      : { text: Predicate.isNumber(turn) ? `Turn ${turn}` : `${turn} Turns` },
  ].filter((segment) => segment !== null);

const captured = (pattern: RegExp, result: ToolResult | null, noun: string) => {
  const n = pattern.exec(result?.summary ?? "")?.[1];

  return n === undefined ? null : count(Number(n), noun);
};

export const traces = (input: typeof TracesInput.Type, result: ToolResult | null) =>
  row(
    ["Listing traces", "Listed traces", "list traces"],
    null,
    filters(input),
    captured(TRACE_COUNT, result, "trace")
  );

export const trace = ({ id }: typeof TracesInput.Type, result: ToolResult | null) =>
  row(
    ["Reading trace", "Read trace", "read trace"],
    shortId(id),
    [],
    captured(SPAN_COUNT, result, "span")
  );

export const span = ({ span: spanId, trace: traceId }: typeof TracesInput.Type) =>
  row(
    ["Reading span", "Read span", "read span"],
    shortId(spanId),
    traceId === undefined ? [] : [{ text: "in trace" }, { text: traceId.slice(0, 8), mono: true }]
  );

const since = (minutes: number | undefined): ReadonlyArray<Segment> =>
  minutes === undefined ? [] : [{ text: `last ${minutes} min` }];

export const traceStats = (
  { name, sinceMinutes }: typeof TracesInput.Type,
  result: ToolResult | null
) =>
  row(
    ["Reading span timings", "Read span timings", "read span timings"],
    mono(name),
    since(sinceMinutes),
    captured(SPAN_COUNT, result, "span")
  );

export const traceErrors = (
  { name, sinceMinutes }: typeof TracesInput.Type,
  result: ToolResult | null
) =>
  row(
    ["Reading error spans", "Read error spans", "read error spans"],
    mono(name),
    since(sinceMinutes),
    captured(SPAN_COUNT, result, "error span")
  );

export const traceCapture = (
  { seconds = 30, until }: typeof TracesInput.Type,
  result: ToolResult | null
) =>
  row(
    ["Capturing spans", "Captured spans", "capture spans"],
    null,
    [
      { text: `for ${seconds}s` },
      ...(until === undefined ? [] : [{ text: `until “${clip(until, 40)}”` }]),
    ],
    captured(SPAN_COUNT, result, "span")
  );

export const traceCompare = ({ name }: typeof TracesInput.Type) =>
  row(["Comparing span timings", "Compared span timings", "compare span timings"], mono(name));

export const compare = () =>
  row(["Comparing route timings", "Compared route timings", "compare route timings"], null);
