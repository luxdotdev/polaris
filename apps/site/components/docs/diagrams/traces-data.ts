/**
 * The Traces figure's traces, after the Desktop App's own fixtures (features/traces/preview):
 * the overdue-totals checkout's turns 10–12, a failing test and a run with 214 repeated calls.
 */

export type TraceSpan = {
  readonly id: string;
  readonly depth: number;
  readonly name: string;
  readonly service: string;
  readonly kind: "server" | "client" | "internal";
  readonly at: number;
  readonly ms: number;
  /** A collapsed run of repeated sibling spans. */
  readonly repeat?: number;
  readonly error?: string;
  readonly attributes: readonly (readonly [string, string])[];
};

export type Trace = {
  readonly id: string;
  readonly turn: string;
  readonly turnNumber: number | null;
  readonly spanCount: number;
  readonly start: string;
  readonly spans: readonly TraceSpan[];
};

const db = (query: string, line: number) =>
  [
    ["db.system.name", "postgresql"],
    ["db.namespace", "ledger_overdue"],
    ["db.query.text", query],
    ["server.address", "localhost"],
    ["code.file.path", "src/invoices/overdue.ts"],
    ["code.line.number", String(line)],
  ] as const;

const http = (method: string, route: string, status = "200") =>
  [
    ["http.request.method", method],
    ["http.route", route],
    ["http.response.status_code", status],
    ["server.port", "3000"],
  ] as const;

const LOAD = "select id, total_cents, currency from invoices where status = 'overdue'";

const ERROR_TRACE: Trace = {
  id: "7be20d94c1f3a5862e0d4c7b9a13f650",
  turn: "TURN 12 · NOW",
  turnNumber: 12,
  spanCount: 6,
  start: "14:01:52.630",
  spans: [
    {
      id: "3c5d7e9f1a2b4c6d",
      depth: 0,
      name: "test overdue-totals",
      service: "ledger-tests",
      kind: "internal",
      at: 0,
      ms: 3100,
      error: "expect(received).toBe(expected)",
      attributes: [
        ["test.name", "overdue totals include fx conversion"],
        ["code.file.path", "test/overdue-totals.test.ts"],
        ["code.line.number", "42"],
      ],
    },
    {
      id: "41e6a8c0d2f4b691",
      depth: 1,
      name: "POST /invoices/overdue",
      service: "ledger-tests",
      kind: "client",
      at: 40,
      ms: 2950,
      attributes: [
        ["http.request.method", "POST"],
        ["url.full", "http://localhost:3000/invoices/overdue"],
      ],
    },
    {
      id: "52f7b9d1e3a5c7f2",
      depth: 2,
      name: "POST /invoices/overdue",
      service: "ledger-api",
      kind: "server",
      at: 45,
      ms: 2940,
      attributes: http("POST", "/invoices/overdue"),
    },
    {
      id: "63a8cae2f4b6d803",
      depth: 3,
      name: "invoices.recalculateOverdue",
      service: "ledger-api",
      kind: "internal",
      at: 50,
      ms: 2900,
      attributes: [["code.function.name", "recalculateOverdue"]],
    },
    {
      id: "74b9dbf3a5c7e914",
      depth: 4,
      name: "SELECT invoices",
      service: "ledger-api",
      kind: "client",
      at: 52,
      ms: 60,
      attributes: db(LOAD, 48),
    },
    {
      id: "85cae0a4b6d8fa25",
      depth: 4,
      name: "GET fx-rates.internal/rates",
      service: "ledger-api",
      kind: "client",
      at: 120,
      ms: 2700,
      error: "connect ETIMEDOUT 10.0.4.12:80",
      attributes: [
        ["http.request.method", "GET"],
        ["url.full", "http://fx-rates.internal/rates?pair=EURUSD"],
        ["error.type", "ETIMEDOUT"],
      ],
    },
  ],
};

const OVERDUE_TRACE: Trace = {
  id: "4f1c0e5b7d2a46c1b3e8d90f61a59a2e",
  turn: "TURN 12 · NOW",
  turnNumber: 12,
  spanCount: 434,
  start: "14:02:11.204",
  spans: [
    {
      id: "9d2e41c07b5a3f18",
      depth: 0,
      name: "POST /invoices/overdue",
      service: "ledger-api",
      kind: "server",
      at: 0,
      ms: 840,
      attributes: http("POST", "/invoices/overdue"),
    },
    {
      id: "a0c4e2b19f7d6e31",
      depth: 1,
      name: "auth.verifySession",
      service: "ledger-api",
      kind: "internal",
      at: 2,
      ms: 6,
      attributes: [],
    },
    {
      id: "b30e4d1a7c2f9e05",
      depth: 1,
      name: "invoices.recalculateOverdue",
      service: "ledger-api",
      kind: "internal",
      at: 10,
      ms: 814,
      attributes: [["code.function.name", "recalculateOverdue"]],
    },
    {
      id: "5e7a19c3d04b2f86",
      depth: 2,
      name: "SELECT invoices",
      service: "ledger-api",
      kind: "client",
      at: 12,
      ms: 42,
      attributes: db(LOAD, 48),
    },
    {
      id: "c100000000000000",
      depth: 2,
      name: "GET fx-rates.internal/rates",
      service: "ledger-api",
      kind: "client",
      at: 58,
      ms: 640,
      repeat: 214,
      attributes: [
        ["http.request.method", "GET"],
        ["url.full", "http://fx-rates.internal/rates?pair=EURUSD"],
      ],
    },
    {
      id: "d200000000000000",
      depth: 3,
      name: "GET /rates",
      service: "fx-rates",
      kind: "server",
      at: 58,
      ms: 636,
      repeat: 214,
      attributes: http("GET", "/rates"),
    },
    {
      id: "a91f5d6e7b8c03c2",
      depth: 2,
      name: "UPDATE invoices",
      service: "ledger-api",
      kind: "client",
      at: 700,
      ms: 112,
      attributes: db("update invoices set total_cents = $1 where id = any($2)", 61),
    },
    {
      id: "e48b0c2d6f1a9735",
      depth: 1,
      name: "res.json",
      service: "ledger-api",
      kind: "internal",
      at: 828,
      ms: 8,
      attributes: [],
    },
  ],
};

/** A request with one query, as most of a checkout's traces are. */
function small(id: string, turn: string, route: string, ms: number, query: string): Trace {
  const [method = "GET", path = "/"] = route.split(" ");

  return {
    id,
    turn,
    turnNumber: turn.startsWith("TURN") ? Number(turn.split(" ")[1]) : null,
    spanCount: 3,
    start: "14:00:04.118",
    spans: [
      {
        id: `${id.slice(0, 14)}01`,
        depth: 0,
        name: route,
        service: "ledger-api",
        kind: "server",
        at: 0,
        ms,
        attributes: http(method, path),
      },
      {
        id: `${id.slice(0, 14)}02`,
        depth: 1,
        name: `SELECT ${query}`,
        service: "ledger-api",
        kind: "client",
        at: ms * 0.05,
        ms: ms * 0.8,
        attributes: db(`select * from ${query}`, 30),
      },
      {
        id: `${id.slice(0, 14)}03`,
        depth: 1,
        name: "res.json",
        service: "ledger-api",
        kind: "internal",
        at: ms * 0.88,
        ms: ms * 0.05,
        attributes: [],
      },
    ],
  };
}

/** Newest turn first, each turn's traces newest first. */
export const TRACES: readonly Trace[] = [
  OVERDUE_TRACE,
  ERROR_TRACE,
  small(
    "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d",
    "TURN 12 · NOW",
    "GET /invoices?status=overdue",
    212,
    "invoices"
  ),
  small("2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e", "TURN 12 · NOW", "GET /customers/:id", 38, "customers"),
  small("3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f", "BETWEEN TURNS", "GET /invoices", 96, "invoices"),
  small("4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a", "TURN 11", "POST /invoices/import", 1920, "invoices"),
];
