/** Data tools bind checkout, Turn and credentials to the authenticated Agent Session. */
import {
  DataValueTags,
  DescribeData,
  QueryData,
  ExecuteDataInput,
  type RequestId,
  type SessionId,
} from "@polaris/protocol";
import { Clock, Effect, Match, Result, Schema, type Redacted } from "effect";
import { decodeToolInput } from "../inputIssues.ts";
import type { DataSessionTools } from "../sessions/data.ts";
import type { SessionTools } from "../sessions/index.ts";
import { cappedLines, describeView, queryView, safeDataText, sourcesView } from "./dataFormat.ts";
import { text } from "./session.ts";
import { RequestId as RetryKey } from "./idempotency.ts";
import { jsonSchema, type BoundTool, type McpToolResult } from "./shared.ts";

const SOURCE = "A data source's name, as data_sources lists it; default the only one.";

const PARAMS =
  "Values bound to the statement's placeholders, in order: null, booleans, strings, numbers, or a tagged BigInt, Numeric, Json, Timestamp or Bytes {length, base64}.";

/** What a caller may bind: a DataValue without its output-only previews (`Truncated`, `Bytes` without base64). */
const ParamValue = Schema.Union([
  Schema.Null,
  Schema.Boolean,
  Schema.String,
  Schema.Finite,
  DataValueTags.cases.BigInt,
  DataValueTags.cases.Numeric,
  DataValueTags.cases.Json,
  DataValueTags.cases.Timestamp,
  Schema.TaggedStruct("Bytes", {
    length: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
    base64: Schema.String,
  }),
]);

const Params = Schema.Array(ParamValue).check(Schema.isMaxLength(10000));

const OptionalSource = Schema.optionalKey(
  DescribeData.payloadSchema.fields.source.annotate({ description: SOURCE })
);

const DescribeInput = Schema.Struct({
  source: OptionalSource,
  table: DescribeData.payloadSchema.fields.table.annotate({
    description: "One table to describe; default every schema and its tables.",
  }),
  sample: DescribeData.payloadSchema.fields.sample.annotate({
    description: "Rows of the table to show: 0 to 20, default none.",
  }),
});

const QueryInput = Schema.Struct({
  source: OptionalSource,
  sql: QueryData.payloadSchema.fields.sql.annotate({ description: "One read-only SQL statement." }),
  params: Schema.optionalKey(Params.annotate({ description: PARAMS })),
  limit: QueryData.payloadSchema.fields.limit.annotate({
    description: "Most rows to return: 1 to 200, default 200.",
  }),
});

const ExecuteInput = Schema.Struct({
  requestId: Schema.optionalKey(RetryKey),
  source: ExecuteDataInput.fields.source.annotate({ description: SOURCE }),
  sql: ExecuteDataInput.fields.sql.annotate({
    description: "One SQL write: previewed, then committed only once the user approves.",
  }),
  params: Schema.optionalKey(Params.annotate({ description: PARAMS })),
  reason: ExecuteDataInput.fields.reason.annotate({
    description: "Why the write is needed, shown to the user with the approval.",
  }),
});

const NO_SOURCES =
  "Polaris looks in .env, compose and config files; the user can add a source in Data (⌘4).";

const failure = (code: string, message: string, fix: string): McpToolResult => ({
  isError: true,
  ...text([`${code}: ${message}`, `Fix: ${fix}`]),
  structuredContent: { code, message, fix },
});

const pending = (
  source: string,
  approvalId: string,
  known: Parameters<typeof safeDataText>[1] = []
): McpToolResult => ({
  ...text([
    `Waiting for the user to approve ${safeDataText(source, known)} in this conversation; call again after they answer`,
  ]),
  structuredContent: { pending: true, approvalId: safeDataText(approvalId, known) },
});

type Failure = Effect.Error<ReturnType<DataSessionTools["describe"]>>;

/** Keep the statement's 30 s timeout plus 5 s headroom within the 60 s MCP budget. */
export const withDataApproval = <A>(
  run: Effect.Effect<A, Failure> | ((approvalId?: RequestId) => Effect.Effect<A, Failure>),
  data: DataSessionTools,
  render: (value: A) => McpToolResult,
  sessionId: SessionId,
  started: number,
  known: Parameters<typeof safeDataText>[1] = [],
  operation: "query" | "execute" = "query"
) => {
  const attempt = Effect.isEffect(run) ? () => run : run;

  return attempt().pipe(
    Effect.map(render),
    Effect.catchTag("DataApprovalRequired", (required) =>
      Effect.gen(function* () {
        const remaining = 55_000 - ((yield* Clock.currentTimeMillis) - started);

        const outcome = yield* data.awaitApproval(
          required.approvalId,
          Math.max(0, remaining),
          sessionId
        );

        return yield* Match.value(outcome).pipe(
          Match.when({ status: "pending" }, () =>
            Effect.succeed(pending(required.sourceName, required.approvalId, known))
          ),
          Match.when({ status: "denied" }, ({ reason }) =>
            Effect.succeed(
              failure(
                "E-DATA-DENIED",
                safeDataText(reason, known),
                operation === "execute"
                  ? "Read the user's reason; try another way with a new preview, or ask the user."
                  : "Don't retry; ask the user."
              )
            )
          ),
          Match.when({ status: "expired" }, ({ reason }) =>
            Effect.succeed(
              failure(
                "E-DATA-EXPIRED",
                safeDataText(reason, known),
                operation === "execute"
                  ? "Call execute again for a new preview; the user is asked again."
                  : `Call ${operation} again; the user is asked again.`
              )
            )
          ),
          Match.when({ status: "approved" }, () =>
            Effect.gen(function* () {
              if (60_000 - ((yield* Clock.currentTimeMillis) - started) < 35_000)
                return {
                  ...text([`Approved; call ${operation} again to run with a fresh timeout.`]),
                  structuredContent: { approved: true },
                };

              return yield* attempt(required.approvalId).pipe(
                Effect.map(render),
                Effect.catchTag("DataApprovalRequired", (again) =>
                  Effect.succeed(pending(again.sourceName, again.approvalId, known))
                )
              );
            })
          ),
          Match.exhaustive
        );
      })
    )
  );
};

const handle = (error: Failure, known: Parameters<typeof safeDataText>[1] = []) =>
  Match.value(error).pipe(
    Match.tag("DataError", (error) =>
      failure(error.code, safeDataText(error.message, known), safeDataText(error.fix, known))
    ),
    Match.tag("Unsupported", () =>
      failure(
        "E-NOT-READY",
        "Data isn't connected on this host",
        "Continue without it: read the schema from the code or migrations. The user can check Data (⌘4)."
      )
    ),
    Match.tag("NotFound", () =>
      failure(
        "E-SESSION",
        "This agent session isn't on this host",
        "Call from an agent session on this host."
      )
    ),
    Match.tag("DataApprovalRequired", (error) =>
      pending(error.sourceName, error.approvalId, known)
    ),
    Match.exhaustive
  );

export const dataTools = (sessionId: SessionId, sessions: SessionTools): BoundTool[] => {
  const make = <S extends Schema.Decoder<unknown>>(
    name: string,
    description: string,
    schema: S,
    run: (
      input: S["Type"],
      data: DataSessionTools,
      started: number
    ) => Effect.Effect<McpToolResult, Failure>
  ): BoundTool => ({
    name,
    description,
    inputSchema:
      name === "data_sources" ? { ...jsonSchema(schema), properties: {} } : jsonSchema(schema),
    // describe, query and execute reach Remote Data Sources too.
    annotations: {
      readOnlyHint: name !== "execute",
      openWorldHint: name !== "data_sources",
      ...(name === "execute" ? { destructiveHint: true } : undefined),
    },
    call: (input, signal) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const started = yield* Clock.currentTimeMillis;
          const decoded = decodeToolInput(name, schema, input);

          if (Result.isFailure(decoded))
            return failure("E-INPUT", decoded.failure.message, decoded.failure.fix);

          if (sessions.data === undefined)
            return failure(
              "E-NOT-READY",
              "Data isn't connected on this host",
              "Continue without it: read the schema from the code or migrations. The user can check Data (⌘4)."
            );

          return yield* run(decoded.success, sessions.data, started);
        }).pipe(Effect.catch((error) => Effect.succeed(handle(error)))),
        { signal }
      ),
  });

  /** The named source, or the only one this session may read; several or none are refused. */
  const sourceOf = (data: DataSessionTools, source: string | undefined) =>
    source === undefined
      ? Effect.map(data.sources(sessionId), ({ sources }) => {
          const readable = sources.filter((s) => s.access !== "denied").map((s) => s.name);

          if (readable.length === 1) return Result.succeed(readable[0]!);

          return Result.fail(
            readable.length === 0
              ? failure("E-INPUT", "This checkout has no readable data source", NO_SOURCES)
              : failure(
                  "E-INPUT",
                  `source is needed: ${readable.length} sources are readable`,
                  `Pass source as one of: ${readable.join(", ")}.`
                )
          );
        })
      : Effect.succeed(Result.succeed(source));

  /** Runs `then` on the resolved source, or answers why there is none. */
  const withSource = (
    data: DataSessionTools,
    source: string | undefined,
    then: (source: string) => Effect.Effect<McpToolResult, Failure>
  ) =>
    Effect.flatMap(sourceOf(data, source), (resolved) =>
      Result.match(resolved, { onSuccess: then, onFailure: Effect.succeed })
    );

  const read = <A>(
    data: DataSessionTools,
    source: string,
    run: (approvalId?: RequestId) => Effect.Effect<A, Failure>,
    render: (value: A, known: ReadonlyArray<Redacted.Redacted<string>>) => McpToolResult,
    started: number,
    operation: "query" | "execute" = "query"
  ) =>
    Effect.gen(function* () {
      const known = yield* data.credentials(sessionId, source);

      return yield* withDataApproval(
        run,
        data,
        (value) => render(value, known),
        sessionId,
        started,
        known,
        operation
      ).pipe(Effect.catch((error) => Effect.succeed(handle(error, known))));
    });

  return [
    make(
      "data_sources",
      "List this checkout's data sources by name, without credentials. Call before describe or query.",
      Schema.Record(Schema.String, Schema.Never),
      (_input, data) =>
        data.sources(sessionId).pipe(
          Effect.map(({ checkout, sources }) => {
            const view = sourcesView(checkout, sources);

            return { ...text([cappedLines(view.lines)]), structuredContent: view.data };
          })
        )
    ),
    make(
      "describe",
      "Describe schemas or a table's columns, indexes and constraints. Optional sample (0–20) uses the logged read-only path. Remote sources need the user's approval.",
      DescribeInput,
      (input, data, started) =>
        withSource(data, input.source, (source) =>
          read(
            data,
            source,
            (approvalId) =>
              data.describe({
                sessionId,
                ...input,
                source,
                ...(approvalId === undefined ? undefined : { approvalId }),
              }),
            (value, known) => {
              const view = describeView(value, known);

              return { ...text([cappedLines(view.lines)]), structuredContent: view.data };
            },
            started
          )
        )
    ),
    make(
      "query",
      "Run one read-only SQL statement with a 30 s timeout. Binds params; limit defaults to 200. Remote sources need the user's approval. Catalog reads show only schema facts. MySQL supports basic SHOW TABLES, SHOW COLUMNS and DESCRIBE, but not EXPLAIN.",
      QueryInput,
      (input, data, started) =>
        withSource(data, input.source, (source) =>
          read(
            data,
            source,
            (approvalId) =>
              data.query({
                sessionId,
                ...input,
                source,
                ...(approvalId === undefined ? undefined : { approvalId }),
              }),
            (value, known) => {
              const view = queryView(value, known, input.sql);

              return { ...text([view.text]), structuredContent: view.data };
            },
            started
          )
        )
    ),
    make(
      "execute",
      "Preview one SQL write in a rolled-back transaction, then ask the user before committing it. Remote sources need remembered read approval and writes allowed. Returns queryId, affected rows and elapsedMs. Reuse requestId with identical arguments to retrieve the same approval or completed receipt, including after a Turn ends.",
      ExecuteInput,
      (input, data, started) =>
        read(
          data,
          input.source,
          () => data.execute({ sessionId, ...input }),
          (value) => ({
            ...text([`Wrote ${value.affected} rows · ${value.queryId}`]),
            structuredContent: {
              queryId: value.queryId,
              affected: value.affected,
              elapsedMs: value.elapsedMs,
            },
          }),
          started,
          "execute"
        )
    ),
  ];
};
