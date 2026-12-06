import type { TraceComparison } from "@polaris/protocol";
import { duration, inline, TRACE_CAP } from "./traceFormat.ts";

type Route = TraceComparison["routes"][number];

const name = (value: string) => {
  const text = inline(value);

  const points = Array.from(text);

  return points.length > 240
    ? `${points.slice(0, 240).join("")}… (${points.length - 240} chars omitted; full name in structuredContent)`
    : text;
};

const row = (route: Route) => {
  const before = route.before;
  const after = route.after;

  const timing =
    before.p50Ms === null || after.p50Ms === null
      ? "no baseline"
      : `p50 ${duration(before.p50Ms)} → ${duration(after.p50Ms)}  p95 ${duration(before.p95Ms!)} → ${duration(after.p95Ms!)}`;

  const span = route.slowestNew;

  return [
    `${name(route.route)}  ${name(route.service)}  ${timing}  runs ${before.count} → ${after.count}`,
    ...(span === undefined
      ? []
      : [
          `  slowest new span: ${name(span.name)}  ${name(span.service)}  ${duration(span.durationMs)}  trace ${span.traceId}  span ${span.spanId}`,
        ]),
    ...(route.partial === undefined
      ? []
      : [`  partial traces excluded: ${route.partial.before} → ${route.partial.after}`]),
  ].join("\n");
};

/** How many times slower b's p95 is than a's; null without a baseline on both sides. */
const ratio = (route: Route) =>
  route.before.p95Ms === null || route.after.p95Ms === null || route.before.p95Ms === 0
    ? null
    : route.after.p95Ms / route.before.p95Ms;

/** At least this ratio counts as slower. */
const SLOWER = 1.1;

const times = (value: number) => `${Number(value.toFixed(1))}×`;

const change = (route: Route) =>
  `${name(route.route)} p95 ${duration(route.before.p95Ms!)} → ${duration(route.after.p95Ms!)} (${times(ratio(route)!)})`;

/** The first line: the most-regressed route, and how many are slower. */
const verdict = (ranked: ReadonlyArray<Route>) => {
  const top = ranked[0];

  if (top === undefined) return "No routes on either side.";

  if (ratio(top) === null)
    return "No baseline: fewer than three samples on a side for every route.";
  const slower = ranked.filter((route) => (ratio(route) ?? 0) >= SLOWER).length;

  if (slower === 0)
    return `No route is 10% slower or more; the largest p95 change is ${change(top)}.`;

  return `${change(top)}; ${slower} ${slower === 1 ? "route" : "routes"} slower by 10% or more.`;
};

/** The verdict, then routes by p95 change (largest first, no baseline last), cut to the cap. */
export const compareView = (comparison: TraceComparison) => {
  const ranked = comparison.routes
    .map((route, index) => ({ route, index, by: ratio(route) }))
    .sort((a, b) => (b.by ?? -1) - (a.by ?? -1) || a.index - b.index)
    .map(({ route }) => route);

  const rows = ranked.map(row);
  const header = `${verdict(ranked)}\nRoute timings · retained traces only · ${rows.length} ${rows.length === 1 ? "route" : "routes"}`;

  const footer = (shown: number) =>
    shown < rows.length
      ? `\n… ${rows.length - shown} routes not shown; pass route to read one.`
      : "";

  let count = 0;
  let length = header.length;

  while (
    count < rows.length &&
    length + 1 + rows[count]!.length + footer(count + 1).length <= TRACE_CAP
  ) {
    length += 1 + rows[count]!.length;
    count++;
  }

  return { text: [header, ...rows.slice(0, count)].join("\n") + footer(count), data: comparison };
};
