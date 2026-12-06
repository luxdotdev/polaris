import {
  SpanIdPrefix,
  TraceCompareSelector,
  type TraceComparison,
  TraceIdPrefix,
  type SessionId,
  type TraceError,
  type TraceFilter,
  type TraceSummary,
} from "@polaris/protocol";
import { Clock, Effect, Match, Result, Schema } from "effect";
import { decodeToolInput } from "../inputIssues.ts";
import type { SessionTools } from "../sessions/index.ts";
import { jsonSchema, READ_ONLY, type BoundTool, type McpToolResult } from "./shared.ts";
import { duration, inline, clipped, TRACE_CAP } from "./traceFormat.ts";
import { compareView } from "./compareFormat.ts";
import { spanView } from "./spanFormat.ts";
import { statsView } from "./statsFormat.ts";
import { captureView } from "./captureFormat.ts";
import { errorsView } from "./errorsFormat.ts";
import type { ReadScopes } from "../../traces/self/reads.ts";
import type { SpanStats, SpanStatsFilter } from "../../traces/stats.ts";
import type { CaptureOptions, CaptureResult } from "../sessions/capture.ts";
import { CAPTURE_SPAN_CAP } from "../../traces/capture.ts";
import type { SpanErrors, SpanErrorsFilter } from "../../traces/errors.ts";
import { AttributeFilters, AttributeKey, TRACES_ATTRIBUTE_SCAN } from "../../traces/attributes.ts";
import type { SpanCompare, SpanCompareFilter } from "../../traces/spanCompare.ts";
import { compareSidesView, resolveSides, TraceCompareInput } from "./traceCompare.ts";

/** A week, the trace store's retention: the widest `trace_stats` window. */
const MAX_STATS_MINUTES = 7 * 24 * 60;

/** `self` reads Polaris's own Self-Traces; allowed only while Developer Mode is on. */
const TraceScopeInput = Schema.Literals(["checkout", "self"]).annotate({
  description:
    "checkout (default) reads this checkout's traces; self reads Polaris's own, in Developer Mode.",
});

const Service = Schema.String.annotate({ description: "Only spans from this service.name." });

const Status = Schema.Literals(["error", "ok"]).annotate({
  description: "Only errored spans, or only ok ones.",
});

const Attributes = AttributeFilters.annotate({
  description: "Up to 5 {key, value} equalities a span's attributes must all match.",
});

const Since = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: MAX_STATS_MINUTES })
).annotate({ description: "Minutes back to read: 1 to a week (10080), default 60." });

const NameMatch = Schema.String.check(Schema.isMaxLength(256)).annotate({
  description: "Span name: a case-insensitive substring.",
});

const Groups = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 })).annotate({
  description: "Most groups to return: 1 to 100, default 20.",
});

export const TracesInput = Schema.Struct({
  turn: Schema.optionalKey(
    Schema.Union([
      Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
      Schema.Literals(["current", "all"]),
    ]).annotate({ description: "A Turn number, current (default) or all." })
  ),
  route: Schema.optionalKey(
    Schema.String.check(Schema.isMaxLength(256)).annotate({
      description: "A glob over the root span's route, such as /api/*.",
    })
  ),
  service: Schema.optionalKey(Service),
  status: Schema.optionalKey(Status),
  minMs: Schema.optionalKey(
    Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)).annotate({
      description: "Only traces at least this many milliseconds long.",
    })
  ),
  limit: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 })).annotate({
      description: "Most traces to return: 1 to 50, default 20.",
    })
  ),
  attributes: Schema.optionalKey(Attributes),
  scope: Schema.optionalKey(TraceScopeInput),
});

export type TracesInput = typeof TracesInput.Type;

export const TraceStatsInput = Schema.Struct({
  sinceMinutes: Schema.optionalKey(Since),
  name: Schema.optionalKey(NameMatch),
  service: Schema.optionalKey(Service),
  status: Schema.optionalKey(Status),
  attributes: Schema.optionalKey(Attributes),
  byAttribute: Schema.optionalKey(
    AttributeKey.annotate({
      description: "Group by this attribute's value instead (alone, unless by is given).",
    })
  ),
  by: Schema.optionalKey(
    Schema.Literals(["name", "service", "both"]).annotate({
      description: "Group by span name, service or both (default).",
    })
  ),
  sort: Schema.optionalKey(
    Schema.Literals(["count", "errors", "slow"]).annotate({
      description: "count (default), errors, or slow (by p95).",
    })
  ),
  limit: Schema.optionalKey(Groups),
  scope: Schema.optionalKey(TraceScopeInput),
});

export type TraceStatsInput = typeof TraceStatsInput.Type;

/** The longest `trace_capture` window; Codex stops a tool call at 60 s, so stay under 50 there. */
export const CAPTURE_LIMIT_SECONDS = 300;

const DEFAULT_CAPTURE_SECONDS = 30;

export const TraceCaptureInput = Schema.Struct({
  seconds: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: CAPTURE_LIMIT_SECONDS })).annotate({
      description: `Seconds to capture: 1 to ${CAPTURE_LIMIT_SECONDS}, default ${DEFAULT_CAPTURE_SECONDS}; under Codex stay below 50.`,
    })
  ),
  until: Schema.optionalKey(
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)).annotate({
      description: "Stop early once a span whose name contains this (any case) has ended.",
    })
  ),
  scope: Schema.optionalKey(TraceScopeInput),
});

export type TraceCaptureInput = typeof TraceCaptureInput.Type;

export const TraceErrorsInput = Schema.Struct({
  sinceMinutes: TraceStatsInput.fields.sinceMinutes,
  name: TraceStatsInput.fields.name,
  service: TraceStatsInput.fields.service,
  limit: Schema.optionalKey(
    Groups.annotate({ description: "Most fingerprints to return: 1 to 100, default 20." })
  ),
  scope: Schema.optionalKey(TraceScopeInput),
});

export type TraceErrorsInput = typeof TraceErrorsInput.Type;

export interface TraceToolContext {
  readonly checkout: string;
  /** Where `trace` and `span` look, first to last; the Self-Trace scope follows while readable. */
  readonly scopes: ReadScopes;
  readonly endpoint: string | null;
  readonly filter: TraceFilter;
  /** Span attribute equalities for `traces`; they read only the newest Spans. */
  readonly attributes?: AttributeFilters;
  readonly turn: number | "all" | null;
}

export interface TraceSessionTools {
  readonly compare: (
    sessionId: SessionId,
    a: TraceCompareSelector,
    b: TraceCompareSelector
  ) => Effect.Effect<TraceComparison, TraceError>;
  readonly context: (
    sessionId: SessionId,
    input: TracesInput
  ) => Effect.Effect<TraceToolContext, TraceError>;
  readonly list: (context: TraceToolContext) => Effect.Effect<
    {
      traces: ReadonlyArray<TraceSummary>;
      total: number;
      history: Record<string, number>;
      errors: Record<string, string>;
      coveredSince?: string;
    },
    TraceError
  >;
  readonly view: (
    context: TraceToolContext,
    id: string,
    focus: "slow" | "errors" | "all"
  ) => Effect.Effect<import("../../traces/workerProtocol.ts").TraceView, TraceError>;
  readonly stats: (
    context: TraceToolContext,
    filter: SpanStatsFilter
  ) => Effect.Effect<SpanStats, TraceError>;
  /** Blocks for the window (or until a matching Span ends), then reads what started in it. */
  readonly capture: (
    context: TraceToolContext,
    options: CaptureOptions
  ) => Effect.Effect<CaptureResult, TraceError>;
  readonly errors: (
    context: TraceToolContext,
    filter: SpanErrorsFilter
  ) => Effect.Effect<SpanErrors, TraceError>;
  readonly spanCompare: (
    context: TraceToolContext,
    filter: SpanCompareFilter
  ) => Effect.Effect<SpanCompare, TraceError>;
  readonly span: (
    sessionId: SessionId,
    context: TraceToolContext,
    trace: string,
    span: string
  ) => Effect.Effect<
    {
      detail: import("@polaris/protocol").SpanDetail;
      start: string;
      dataSource?: { id: string; name: string };
    },
    TraceError
  >;
}

const failure = (code: string, message: string, fix: string): McpToolResult => ({
  isError: true,
  content: [
    {
      type: "text",
      text: `${code}: ${inline(message)}\nFix: ${inline(fix)}`.slice(0, TRACE_CAP).toWellFormed(),
    },
  ],
  structuredContent: { code, message: safeString(message), fix: safeString(fix) },
});

const safeString = (value: string) =>
  value.toWellFormed().replace(/[\u202a-\u202e\u2066-\u2069]/gu, " ");

const safeJson = (value: Schema.Json): Schema.Json => {
  if (Schema.is(Schema.String)(value)) return safeString(value);

  if (value === null || Schema.is(Schema.Number)(value) || Schema.is(Schema.Boolean)(value))
    return value;

  if (Array.isArray(value)) return value.map(safeJson);

  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [safeString(key), safeJson(item)])
  );
};

const viewResult = (view: { text: string; data: Schema.JsonObject }): McpToolResult => ({
  content: [{ type: "text", text: view.text }],
  structuredContent: Object.fromEntries(
    Object.entries(view.data).map(([key, value]) => [safeString(key), safeJson(value)])
  ),
});

const listView = (
  page: {
    traces: ReadonlyArray<TraceSummary>;
    total: number;
    history: Record<string, number>;
    errors: Record<string, string>;
    coveredSince?: string;
  },
  turn: TraceToolContext["turn"]
) => {
  const cell = (value: string) => clipped(inline(value), 200, "value", "traces");

  const rows = page.traces.map(
    (trace) =>
      `${trace.id}  ${cell(trace.root)}  ${cell(trace.service)}  ${duration(trace.durationMs)}  ${trace.spans} spans  ${trace.services.length} services${page.history[trace.id] === undefined ? "" : `  SLOW (usually ${duration(page.history[trace.id]!)})`}${trace.errors ? `  ${trace.errors} ERROR${page.errors[trace.id] ? `: ${cell(page.errors[trace.id]!)}` : ""}` : ""}`
  );

  const label = Match.value(turn).pipe(
    Match.when("all", () => "All turns"),
    Match.when(null, () => "Between turns"),
    Match.orElse((number) => `Turn ${number}`)
  );

  const scanned =
    page.coveredSince === undefined
      ? ""
      : `\nAttribute filters read only the newest ${TRACES_ATTRIBUTE_SCAN} spans, from ${page.coveredSince}.`;

  let count = rows.length;

  const title = () =>
    `${label} · ${page.total} traces${count < page.total ? ` (${count} shown of ${page.total}; add limit or narrow filters)` : ""}${scanned}`;

  while (count > 0 && [title(), ...rows.slice(0, count)].join("\n").length > TRACE_CAP) count--;

  const traces = page.traces.slice(0, count).map((trace) => ({
    id: trace.id,
    root: trace.root,
    service: trace.service,
    durationMs: trace.durationMs,
    spans: trace.spans,
    services: trace.services,
    errors: trace.errors,
    ...(page.errors[trace.id] === undefined ? undefined : { errorMessage: page.errors[trace.id]! }),
    turn: trace.turn,
    startedAt: trace.startedAt,
    ...(page.history[trace.id] === undefined
      ? undefined
      : { slow: { usualMs: page.history[trace.id]! } }),
  }));

  return {
    text: [title(), ...rows.slice(0, count)].join("\n"),
    data: {
      traces,
      ...(page.coveredSince === undefined ? undefined : { coveredSince: page.coveredSince }),
    },
  };
};

/** The window's start for a `sinceMinutes` input, default an hour. */
const windowOf = Effect.fnUntraced(function* (sinceMinutes: number | undefined) {
  const minutes = sinceMinutes ?? 60;
  const sinceMs = (yield* Clock.currentTimeMillis) - minutes * 60_000;

  return { minutes, sinceMs, since: new Date(sinceMs).toISOString() };
});

const scoped = (scope: "checkout" | "self" | undefined): TracesInput =>
  scope === undefined ? { turn: "all" } : { turn: "all", scope };

export const traceTools = (sessionId: SessionId, sessions: SessionTools): BoundTool[] => {
  const make = <S extends Schema.Decoder<unknown>>(
    name: string,
    description: string,
    schema: S,
    run: (input: S["Type"], traces: TraceSessionTools) => Effect.Effect<McpToolResult, TraceError>
  ): BoundTool => ({
    name,
    description,
    inputSchema: jsonSchema(schema),
    annotations: READ_ONLY,
    call: (input, signal) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const decoded = decodeToolInput(name, schema, input);

          if (Result.isFailure(decoded))
            return failure(
              "E-INPUT",
              decoded.failure.message,
              `${decoded.failure.fix} Trace ids are 8–32 lowercase hex characters; span ids are 8–16 lowercase hex characters.`
            );

          if (sessions.traces === undefined)
            return failure(
              "E-TRACE-UNAVAILABLE",
              "Traces isn't connected on this host.",
              "The user can check Traces (⌘5) and Set up tracing."
            );

          return yield* run(decoded.success, sessions.traces);
        }).pipe(
          Effect.catchTag("TraceError", (error) =>
            Effect.succeed(failure(error.code, error.message, error.fix))
          )
        ),
        { signal }
      ),
  });

  return [
    make(
      "traces",
      "List this checkout's traces, newest first, for the current Turn unless turn says otherwise. A trace matches attributes when one of its spans among the newest 20,000 has them all.",
      TracesInput,
      (input, traces) =>
        Effect.gen(function* () {
          const context = yield* traces.context(sessionId, input);

          return viewResult(listView(yield* traces.list(context), context.turn));
        })
    ),
    make(
      "trace",
      "Summarise a trace as a tree with errors, critical path and repeated siblings collapsed. Finds Polaris's own traces too while Developer Mode is on.",
      Schema.Struct({
        id: TraceIdPrefix.annotate({
          description: "A trace id, or a unique prefix of at least 8 lowercase hex characters.",
        }),
        focus: Schema.optionalKey(
          Schema.Literals(["slow", "errors", "all"]).annotate({
            description: "What to expand: slow (default), errors or all.",
          })
        ),
        scope: Schema.optionalKey(TraceScopeInput),
      }),
      (input, traces) =>
        Effect.gen(function* () {
          const context = yield* traces.context(sessionId, scoped(input.scope));

          return viewResult(yield* traces.view(context, input.id, input.focus ?? "slow"));
        })
    ),
    make(
      "span",
      "Read one full span, grouped attributes, events, exception stack, newest 20 logs, links and code location. Database spans name a matching data source. Finds Polaris's own spans too while Developer Mode is on.",
      Schema.Struct({
        trace: TraceIdPrefix.annotate({
          description: "The trace id, or a unique prefix of at least 8 lowercase hex characters.",
        }),
        span: SpanIdPrefix.annotate({
          description: "The span id, or a unique prefix of at least 8 lowercase hex characters.",
        }),
        scope: Schema.optionalKey(TraceScopeInput),
      }),
      (input, traces) =>
        Effect.gen(function* () {
          const context = yield* traces.context(sessionId, scoped(input.scope));
          const result = yield* traces.span(sessionId, context, input.trace, input.span);

          return viewResult(spanView(result.detail, result.start, result.dataSource));
        })
    ),
    make(
      "trace_stats",
      "Count spans in groups over a recent window: count, errors, p50/p95/max ms, latest start and an example trace and span (an errored one when there are errors). Reads at most the newest 20,000 matching spans.",
      TraceStatsInput,
      (input, traces) =>
        Effect.gen(function* () {
          const context = yield* traces.context(sessionId, scoped(input.scope));
          const window = yield* windowOf(input.sinceMinutes);
          const { sinceMinutes: _since, scope: _scope, byAttribute, ...filters } = input;

          const stats = yield* traces.stats(context, {
            ...filters,
            sinceMs: window.sinceMs,
            by: input.by ?? (byAttribute === undefined ? "both" : "none"),
            ...(byAttribute === undefined ? undefined : { attribute: byAttribute }),
            sort: input.sort ?? "count",
            limit: input.limit ?? 20,
          });

          return viewResult(statsView(stats, { ...window, attribute: byAttribute }));
        })
    ),
    make(
      "trace_errors",
      "Group recent error spans by fingerprint: the message's first line with ids, numbers, quoted text, paths and URLs replaced. Each has one raw example message, count, first and last seen, services, its top span names and the newest trace and span. Reads at most the newest 20,000 error spans.",
      TraceErrorsInput,
      (input, traces) =>
        Effect.gen(function* () {
          const context = yield* traces.context(sessionId, scoped(input.scope));
          const window = yield* windowOf(input.sinceMinutes);
          const { sinceMinutes: _since, scope: _scope, ...filters } = input;

          const errors = yield* traces.errors(context, {
            ...filters,
            sinceMs: window.sinceMs,
            limit: input.limit ?? 20,
          });

          return viewResult(errorsView(errors, window));
        })
    ),
    make(
      "trace_capture",
      `Capture what happens next: block for seconds, or until a named span ends, then (after a short wait for late batches) return every span that started in the window across all services, grouped by trace in time order as trees, with span ids for span. In Polaris's own traces a Desktop App user action is a polaris.action.<id> root. At most ${CAPTURE_SPAN_CAP} spans.`,
      TraceCaptureInput,
      (input, traces) =>
        Effect.gen(function* () {
          const context = yield* traces.context(sessionId, scoped(input.scope));

          const result = yield* traces.capture(context, {
            seconds: input.seconds ?? DEFAULT_CAPTURE_SECONDS,
            ...(input.until === undefined ? undefined : { until: input.until }),
          });

          return viewResult(
            captureView(result.capture, {
              startMs: result.startMs,
              endMs: result.endMs,
              scope: input.scope ?? "checkout",
              until: input.until ?? null,
              matched: result.matched,
            })
          );
        })
    ),
    make(
      "trace_compare",
      "Compare span groups (name and service) between two sides, a and b: count, error rate and p95, listing groups that appeared, disappeared or changed by 10% or more, largest change first (counts as each side's share of spans, so unequal windows compare). Omit a to compare b with the window of the same length just before it. Each side reads at most the newest 20,000 matching spans.",
      TraceCompareInput,
      (input, traces) =>
        Effect.gen(function* () {
          const context = yield* traces.context(sessionId, scoped(input.scope));
          const sides = yield* resolveSides(input, yield* Clock.currentTimeMillis);
          const { a: _a, b: _b, scope: _scope, ...filters } = input;

          const result = yield* traces.spanCompare(context, {
            ...filters,
            ...sides,
            limit: input.limit ?? 20,
          });

          return viewResult(compareSidesView(result, sides));
        })
    ),
    make(
      "compare",
      "Compare route p50/p95 timings, counts and slowest new spans. Select two turns (a Turn, or a Turns range from firstTurnId through lastTurnId) or two trace ids; omit a for earlier retained turns against turn b. Fewer than three samples on either side means no baseline.",
      Schema.Struct({
        a: Schema.optionalKey(
          TraceCompareSelector.annotate({
            description:
              "The baseline: a Turn, a Turns range or a trace; default earlier retained Turns.",
          })
        ),
        b: TraceCompareSelector.annotate({
          description:
            "What to compare: a Turn, a Turns range (firstTurnId..lastTurnId) or a trace.",
        }),
      }),
      (input, traces) =>
        Effect.gen(function* () {
          yield* traces.context(sessionId, { turn: "all" });

          return viewResult(
            compareView(
              yield* traces.compare(
                sessionId,
                input.a ?? TraceCompareSelector.cases.Baseline.make({}),
                input.b
              )
            )
          );
        })
    ),
  ];
};
