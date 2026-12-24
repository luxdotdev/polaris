import { sourceKey } from "./approvalStore.ts";
/** Shared agent and Client reads, attribution and bounded result streams. */
import {
  DataError,
  type DataSource,
  QueryLogEntry,
  QueryResult,
  SchemaTree,
  TableDetail,
  dataJsonBytes,
  type SessionId,
} from "@polaris/protocol";
import { Effect, Predicate, Schema, Stream } from "effect";
import { hostRecordsHeld, roundsHoldingTranscripts } from "../constellation/sweeps/index.ts";
import { EventStore } from "../store/EventStore.ts";
import { workingTurn } from "../store/model.ts";
import { DataSources, type DataQueries } from "./index.ts";
import { DataApprovals } from "./approvals.ts";
import { QueryLog } from "./queryLog.ts";
import { DataPools } from "./pools.ts";
import { readEffect, knownCredentials } from "./execution.ts";
import { readCatalog } from "./catalog.ts";
import { resultChunks } from "./chunks.ts";
import { isDaemonSource } from "./daemonSources.ts";
import { resolveReadSource } from "./readSource.ts";
import { writeQueries } from "./writeQueries.ts";
import { readParams, scrubLogText } from "./writeRedaction.ts";
import { type DataAgentContext } from "./approvalRequired.ts";
import { annotateDescribed, annotateRead, annotateSource } from "./spanAttributes.ts";

const noSession = () =>
  new DataError({
    code: "E-DATA-UNKNOWN-SOURCE",
    message: "This agent session no longer exists.",
    fix: "Select an agent session and list its data sources again.",
  });

export const queries = Effect.gen(function* () {
  const sources = yield* DataSources;
  const approvals = yield* DataApprovals;
  const log = yield* QueryLog;
  const store = yield* EventStore;
  const pools = new DataPools();
  yield* Effect.addFinalizer(() => Effect.promise(() => pools.close()));

  const context = Effect.fnUntraced(function* (sessionId: SessionId, agent: DataAgentContext = {}) {
    const record = (yield* store.model).sessions.get(sessionId);

    if (!record) return yield* noSession();
    const current = workingTurn(record);
    const turn = agent.turn ?? current?.id;

    if (agent.tool !== undefined && (turn === undefined || turn !== current?.id))
      return yield* new DataError({
        code: "E-DATA-DENIED",
        message: "The query's turn is no longer active.",
        fix: "Run the query in the current turn.",
      });

    const author: QueryLogEntry["author"] =
      agent.tool !== undefined && turn !== undefined
        ? { kind: "agent", sessionId, turn }
        : { kind: "user", sessionId, ...(turn === undefined ? undefined : { turn }) };

    return { checkout: record.session.cwd, author };
  });

  const admitStateSource = (input: { readonly tool?: unknown }, source: DataSource) =>
    Effect.suspend(() =>
      input.tool !== undefined &&
      source.foundIn.kind === "daemon" &&
      source.foundIn.file === "state.sqlite" &&
      store.memoryPrivacy.hasExposures()
        ? Effect.fail(
            new DataError({
              code: "E-DATA-DENIED",
              message:
                "The Daemon state database is not available to agents while it holds private session context.",
              fix: "Ask the user to run this query in Data, or choose a different source.",
            })
          )
        : Effect.void
    );

  /** A pair's worker of running paired Sweeps reads no Daemon Source: it holds every pair's work. */
  const alone = Effect.fnUntraced(function* (
    input: { readonly sessionId: SessionId; readonly tool?: unknown },
    source: DataSource
  ) {
    if (input.tool === undefined || !isDaemonSource(source)) return;

    const held = hostRecordsHeld(yield* store.model, input.sessionId, "the Daemon's own databases");

    if (held !== null) return yield* new DataError({ code: "E-DATA-DENIED", ...held });
    const reviews = roundsHoldingTranscripts((yield* store.model).constellations);

    // V-403: it holds every session's Turns, a running pair's too.
    if (
      reviews !== null &&
      source.foundIn.kind === "daemon" &&
      source.foundIn.file === "state.sqlite"
    )
      return yield* new DataError({
        code: "E-DATA-DENIED",
        message: `The Daemon state database holds the Turns of ${reviews}'s paired Sweeps, which no agent reads while they run.`,
        fix: `Query it when ${reviews} settles, or choose a different source.`,
      });
  });

  const writes = yield* writeQueries(sources, approvals, log, pools, context, store);

  const query = Effect.fnUntraced(function* (
    input: Parameters<DataQueries["Service"]["query"]>[0],
    limit: number = input.limit ?? 200,
    agentCap = true,
    authorized = false
  ) {
    const ctx = yield* context(input.sessionId, input);
    const started = performance.now();

    let entry = new QueryLogEntry({
      id: `q_${crypto.randomUUID()}`,
      checkout: ctx.checkout,
      source: { id: input.source, name: input.source },
      sql: scrubLogText(input.sql).slice(0, 32000),
      state: "running",
      author: ctx.author,
      at: new Date().toISOString(),
      tool: input.tool ?? "query",
    });

    const work = Effect.gen(function* () {
      const resolved = yield* resolveReadSource(sources, input);
      yield* annotateSource(resolved.source);
      yield* alone(input, resolved.source);
      yield* admitStateSource(input, resolved.source);
      const known = knownCredentials(resolved.connection);
      entry = new QueryLogEntry({
        ...Schema.decodeUnknownSync(Schema.Struct(QueryLogEntry.fields))(entry),
        source: { id: resolved.source.id, name: resolved.source.name },
        target: sourceKey(resolved.source),
        sql: scrubLogText(input.sql, known).slice(0, 32000),
      });

      if (resolved.source.locality === "local" && dataJsonBytes([...(input.params ?? [])]) < 16000)
        entry = new QueryLogEntry({
          ...Schema.decodeUnknownSync(Schema.Struct(QueryLogEntry.fields))(entry),
          params: readParams(input.sql, input.params ?? [], known),
        });
      yield* log.put(entry);

      if (input.tool !== undefined && !authorized)
        yield* approvals.require(input.sessionId, resolved.source, input.turn, input.approvalId);

      if (sources.inspect) yield* sources.inspect(resolved.source, resolved.connection);

      yield* log.touch(entry);

      const result = yield* readEffect(pools, {
        source: resolved.source,
        connection: resolved.connection,
        sql: input.sql,
        params: input.params ?? [],
        limit,
        redact: input.tool !== undefined,
      });

      const { hidden } = result;

      const shown =
        hidden === undefined
          ? result.rows
          : result.rows.map((row) => row.map((cell, i) => (hidden[i] ? "[redacted]" : cell)));

      let rows = shown;

      if (agentCap) {
        let used = JSON.stringify(result.columns).length + 256;
        rows = [];

        for (const row of shown) {
          const size = JSON.stringify(row).length + 1;

          if (used + size > 16000) break;
          used += size;
          rows.push(row);
        }
      }

      const elapsedMs = performance.now() - started;
      yield* log.put(
        new QueryLogEntry({
          ...Schema.decodeUnknownSync(Schema.Struct(QueryLogEntry.fields))(entry),
          state: "completed",
          rows: rows.length,
          elapsedMs,
        })
      );

      yield* admitStateSource(input, resolved.source);

      return {
        queryId: entry.id,
        columns: result.columns,
        rows,
        rowCount: rows.length,
        returned: rows.length,
        truncated: result.truncated || rows.length < result.rows.length,
        elapsedMs,
        ...(hidden === undefined ? undefined : { hidden }),
      };
    });

    return yield* work.pipe(
      Effect.tapError((error) =>
        Predicate.isTagged(error, "DataApprovalRequired")
          ? log.put(
              new QueryLogEntry({
                ...Schema.decodeUnknownSync(Schema.Struct(QueryLogEntry.fields))(entry),
                state: "waiting-approval",
                approval: { id: error.approvalId, status: "pending" },
              })
            )
          : log.put(
              new QueryLogEntry({
                ...Schema.decodeUnknownSync(Schema.Struct(QueryLogEntry.fields))(entry),
                state: "failed",
                error: scrubLogText(error.message),
                elapsedMs: performance.now() - started,
              })
            )
      ),
      Effect.onInterrupt(() =>
        log
          .put(
            new QueryLogEntry({
              ...Schema.decodeUnknownSync(Schema.Struct(QueryLogEntry.fields))(entry),
              state: "cancelled",
              elapsedMs: performance.now() - started,
            })
          )
          .pipe(Effect.ignore)
      )
    );
  });

  const describe: DataQueries["Service"]["describe"] = Effect.fnUntraced(function* (input) {
    const ctx = yield* context(input.sessionId, input);
    const resolved = yield* resolveReadSource(sources, input);
    yield* annotateSource(resolved.source, input.table);
    yield* alone(input, resolved.source);
    yield* admitStateSource(input, resolved.source);

    if (input.tool !== undefined)
      yield* approvals.require(input.sessionId, resolved.source, input.turn, input.approvalId);

    if (sources.inspect) yield* sources.inspect(resolved.source, resolved.connection);
    yield* log.touch(
      new QueryLogEntry({
        id: `describe:${crypto.randomUUID()}`,
        checkout: ctx.checkout,
        source: { id: resolved.source.id, name: resolved.source.name },
        target: sourceKey(resolved.source),
        sql: "",
        state: "running",
        author: ctx.author,
        tool: "describe",
        at: new Date().toISOString(),
      })
    );
    const result = yield* readCatalog(pools, resolved, input.table);
    const tree = result instanceof SchemaTree;
    yield* annotateDescribed(tree ? "tree" : "table");

    yield* admitStateSource(input, resolved.source);

    if (tree) return result;

    if ((input.sample ?? 0) === 0) return result.detail;

    const { hidden: _hidden, ...sample } = yield* query(
      { ...input, sql: result.sampleSql, limit: input.sample ?? 0 },
      input.sample ?? 0,
      true,
      true
    );

    return new TableDetail({
      ...Schema.decodeUnknownSync(Schema.Struct(TableDetail.fields))(result.detail),
      sample: new QueryResult(sample),
    });
  });

  const queryStream: DataQueries["Service"]["queryStream"] = (input) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const result = yield* query(input, input.limit ?? 10000, false);
        yield* annotateRead(result);

        return Stream.fromIterable(resultChunks(result));
      })
    );

  const checkout = Effect.fnUntraced(function* (sessionId: SessionId) {
    return (yield* context(sessionId)).checkout;
  });

  return {
    ...writes,
    query: (input) =>
      query(input).pipe(
        Effect.tap(annotateRead),
        Effect.map(({ hidden, ...result }) =>
          Object.assign(
            new QueryResult(result),
            hidden === undefined ? undefined : { credentialsHidden: true }
          )
        )
      ),
    describe,
    queryStream,
    awaitApproval: (id, timeout) =>
      approvals
        .awaitApproval(id, timeout)
        .pipe(Effect.catch(() => Effect.succeed({ status: "pending" as const }))),
    recordOutside: Effect.fnUntraced(function* (input) {
      const ctx = yield* context(input.sessionId);
      const resolved = yield* sources.resolve(input);

      const command = scrubLogText(input.command, knownCredentials(resolved.connection)).slice(
        0,
        32000
      );

      yield* log.put(
        new QueryLogEntry({
          id: `outside:${input.sessionId}:${input.itemId}`,
          checkout: ctx.checkout,
          source: { id: resolved.source.id, name: resolved.source.name },
          target: sourceKey(resolved.source),
          sql: command,
          state: "completed",
          author: { kind: "outside", sessionId: input.sessionId, turn: input.turn, command },
          tool: "shell",
          at: new Date().toISOString(),
        }),
        true
      );
    }),
    watchLog: (input) =>
      Stream.unwrap(Effect.map(checkout(input.sessionId), (path) => log.watch(path))),
    pageLog: Effect.fnUntraced(function* (input) {
      return yield* log.page(yield* checkout(input.sessionId), input.before, input.limit);
    }),
  } satisfies DataQueries["Service"];
});
