/** Example trace data for the Traces visualization: an hour of POST /checkout around a deploy. */

/** A seeded generator (mulberry32), so the server and the browser draw the same samples. */
function seeded(seed: number) {
  let state = seed;

  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;

    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const random = seeded(20_261_204);

/** A standard normal sample (Box–Muller). */
const normal = () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());

export const MINUTES = 60;

/** The deploy lands at minute 30, 14:30 on the clock. */
export const DEPLOY = 30;

export const clockAt = (minute: number) => `14:${String(minute).padStart(2, "0")}`;

/** Before the deploy, one batched query; after it, one query per cart item. */
function latency(minute: number) {
  const base = Math.exp(Math.log(105) + 0.32 * normal());

  if (minute < DEPLOY || random() < 0.5) return base;
  const items = 2 + Math.floor(random() * 13);

  return 70 + items * 66 * (1 + 0.12 * normal());
}

const percentile = (sorted: readonly number[], p: number) =>
  sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? 0;

export type MinuteStats = {
  readonly minute: number;
  readonly requests: number;
  readonly p50: number;
  readonly p95: number;
  readonly p99: number;
  readonly samples: readonly number[];
};

export const SERIES_BY_MINUTE: readonly MinuteStats[] = Array.from(
  { length: MINUTES },
  (_, minute) => {
    const requests = 42 + Math.floor(random() * 14);
    const samples = Array.from({ length: requests }, () => latency(minute)).sort((a, b) => a - b);

    return {
      minute,
      requests,
      p50: percentile(samples, 0.5),
      p95: percentile(samples, 0.95),
      p99: percentile(samples, 0.99),
      samples,
    };
  }
);

/** p50, p95 and p99 over a window of minutes. */
export function windowStats(from: number, to: number) {
  const samples = SERIES_BY_MINUTE.slice(from, to)
    .flatMap((stats) => stats.samples)
    .sort((a, b) => a - b);

  return {
    count: samples.length,
    p50: percentile(samples, 0.5),
    p95: percentile(samples, 0.95),
    p99: percentile(samples, 0.99),
  };
}

/** Heatmap rows, low to high: each bucket's upper bound in ms. */
export const BUCKETS = [75, 100, 150, 200, 300, 500, 750, 1000, 1500, Infinity] as const;

export const bucketLabel = (index: number) => {
  const low = index === 0 ? 0 : (BUCKETS[index - 1] ?? 0);

  return index === BUCKETS.length - 1 ? `≥ ${low}` : `${low}–${BUCKETS[index]}`;
};

/** counts[minute][bucket]: how many requests in that minute fell in that latency bucket. */
export const HEAT: readonly (readonly number[])[] = SERIES_BY_MINUTE.map((stats) =>
  BUCKETS.map(
    (high, index) =>
      stats.samples.filter((ms) => ms < high && ms >= (index === 0 ? 0 : (BUCKETS[index - 1] ?? 0)))
        .length
  )
);

export const HEAT_MAX = Math.max(...HEAT.flat());

export const ms = (value: number) =>
  value >= 1000 ? `${(value / 1000).toFixed(2)} s` : `${Math.round(value)} ms`;

export type Span = {
  readonly id: string;
  readonly name: string;
  readonly service: "gateway" | "orders" | "postgres" | "queue";
  readonly start: number;
  readonly duration: number;
  readonly depth: number;
  readonly attributes: readonly (readonly [string, string])[];
};

const POINTS_QUERY = "SELECT points FROM loyalty_points WHERE item_id = $1";

const query = (index: number, start: number): Span => ({
  id: `q${index}`,
  name: "SELECT loyalty_points",
  service: "postgres",
  start,
  duration: 66,
  depth: 3,
  attributes: [
    ["db.system", "postgresql"],
    ["db.statement", POINTS_QUERY],
    ["db.rows_returned", "1"],
    ["cart.item_index", String(index + 1)],
  ],
});

const head = (total: number, traceId: string): readonly Span[] => [
  {
    id: "root",
    name: "POST /checkout",
    service: "gateway",
    start: 0,
    duration: total,
    depth: 0,
    attributes: [
      ["http.route", "/checkout"],
      ["http.status_code", "202"],
      ["trace_id", traceId],
    ],
  },
  {
    id: "auth",
    name: "auth.verify",
    service: "gateway",
    start: 2,
    duration: 8,
    depth: 1,
    attributes: [["auth.method", "session"]],
  },
  {
    id: "insert",
    name: "INSERT orders",
    service: "postgres",
    start: 14,
    duration: 7,
    depth: 2,
    attributes: [
      ["db.system", "postgresql"],
      ["db.statement", "INSERT INTO orders (…) VALUES (…)"],
    ],
  },
];

const tail = (start: number, ordersEnd: number): readonly Span[] => [
  {
    id: "enqueue",
    name: "payments.enqueue",
    service: "queue",
    start,
    duration: 9,
    depth: 2,
    attributes: [
      ["messaging.system", "redis"],
      ["messaging.destination", "payment-jobs"],
    ],
  },
  {
    id: "orders",
    name: "orders.create",
    service: "orders",
    start: 12,
    duration: ordersEnd - 12,
    depth: 1,
    attributes: [["code.function", "createOrder"]],
  },
];

const loyalty = (start: number, duration: number, items: number, sha: string): Span => ({
  id: "loyalty",
  name: "loyalty.points",
  service: "orders",
  start,
  duration,
  depth: 2,
  attributes: [
    ["cart.items", String(items)],
    ["code.function", "getPointsForCart"],
    ["code.filepath", "src/loyalty/points.ts:41"],
    ["deploy.sha", sha],
  ],
});

const order = ["root", "auth", "orders", "insert", "loyalty"];

/** Spans in tree order: parents first, the loyalty queries under loyalty.points, the enqueue last. */
const tree = (spans: readonly Span[]) =>
  [...spans].sort((a, b) => {
    const rank = (span: Span) => {
      if (span.id === "enqueue") return 99;

      return span.id.startsWith("q") ? order.length : order.indexOf(span.id);
    };

    return rank(a) - rank(b) || a.start - b.start;
  });

export const TRACE_BEFORE: readonly Span[] = tree([
  ...head(128, "4f1c…a9e2"),
  loyalty(22, 70, 12, "b81e3d0"),
  {
    ...query(0, 24),
    name: "SELECT loyalty_points (batched)",
    attributes: [
      ["db.system", "postgresql"],
      ["db.statement", "SELECT item_id, points FROM loyalty_points WHERE item_id = ANY($1)"],
      ["db.rows_returned", "12"],
    ],
  },
  ...tail(94, 120),
]);

const QUERIES = 12;

export const TRACE_AFTER: readonly Span[] = tree([
  ...head(912, "9a07…31d4"),
  loyalty(22, QUERIES * 70 + 2, QUERIES, "e40c7f2"),
  ...Array.from({ length: QUERIES }, (_, index) => query(index, 24 + index * 70)),
  ...tail(QUERIES * 70 + 28, QUERIES * 70 + 44),
]);
