/** Opt-in: a failed agent call leaves no row value in the log, the events, the approval or a span (V-525). */
import { expect, test } from "bun:test";
import { ApprovalDecision, Unsupported } from "@polaris/protocol";
import { Cause, Effect, Exit, Layer, Predicate, Redacted, Stream, Tracer } from "effect";
import { decideSession } from "../engine/session.ts";
import { EventStore } from "../store/EventStore.ts";
import { DataApprovals } from "./approvals.ts";
import { approvalLayer, seedDataSession, started } from "./approvals.testing.ts";
import { DataQueries, DataSources } from "./index.ts";
import { QueryLog } from "./queryLog.ts";
import { databaseUrl, writeFixture } from "./writeFixes.testing.ts";
import { writeRequestKey } from "./writeIdentity.ts";

const SECRET = "S3CRET";

for (const engine of ["postgres", "mysql"] as const)
  test.skipIf(!databaseUrl(engine))(
    `${engine}: a failed read, preview and approved write record no row value`,
    async () => {
      const { admin, source, connection, url, name: t, close } = writeFixture(engine, "ar");
      const unavailable = () => Effect.fail(new Unsupported({ capability: "test" }));

      const sources = Layer.succeed(
        DataSources,
        DataSources.of({
          list: () => Effect.succeed([source]),
          refresh: () => Effect.succeed([source]),
          resolve: () => Effect.succeed({ source, connection, matchUrl: Redacted.make(url) }),
          watch: () => Stream.succeed([source]),
          save: unavailable,
          remove: unavailable,
          label: unavailable,
          access: unavailable,
        })
      );

      const layer = DataQueries.layer.pipe(
        Layer.provideMerge(Layer.merge(sources, QueryLog.layer)),
        Layer.provideMerge(approvalLayer())
      );

      const spans: Array<Tracer.NativeSpan> = [];

      const tracer = Tracer.make({
        span(options) {
          const span = new Tracer.NativeSpan(options);
          spans.push(span);

          return span;
        },
      });

      try {
        await admin.unsafe(`CREATE TABLE ${t}(id int PRIMARY KEY, password varchar(50))`);
        await admin.unsafe(`CREATE TABLE ${t}_to(id int PRIMARY KEY, n int)`);
        await admin.unsafe(`INSERT INTO ${t} VALUES (1, '${SECRET}')`);

        await Effect.runPromise(
          Effect.scoped(
            Effect.gen(function* () {
              yield* seedDataSession;
              const queries = yield* DataQueries;
              const approvals = yield* DataApprovals;
              const store = yield* EventStore;

              const call = {
                sessionId: started.session.id,
                turn: started.turns[0]!.id,
                source: source.name,
              };

              const input = {
                ...call,
                tool: "execute" as const,
                sql: `INSERT INTO ${t}_to SELECT id, ${engine === "postgres" ? "password::int" : "password"} FROM ${t}`,
                reason: "Copy",
                requestId: "copy",
              };

              const cast = engine === "postgres" ? "password::int" : "uuid_to_bin(password)";

              /** The call's error, with a span around it as the tools and RPCs have. */
              const fails = <A, Err>(run: Effect.Effect<A, Err>) =>
                Effect.flip(run.pipe(Effect.withSpan("data.call")));

              const failed = [
                yield* fails(
                  queries.query({ ...call, tool: "query", sql: `SELECT ${cast} FROM ${t}` })
                ),
                yield* fails(queries.execute({ ...input, requestId: "preview" })),
              ];

              // The preview passes, then the row changes before the approved write runs.
              yield* Effect.promise(() => admin.unsafe(`UPDATE ${t} SET password='7'`));
              const required = yield* fails(queries.execute(input));

              if (!Predicate.isTagged(required, "DataApprovalRequired"))
                throw new Error(required.message);

              yield* store.commit({
                commandId: null,
                decide: (model) =>
                  Effect.succeed(
                    decideSession(model.sessions.get(call.sessionId), {
                      type: "approval.respond",
                      requestId: required.approvalId,
                      decision: ApprovalDecision.cases.Allow.make({ remember: false }),
                      resolvedBy: "test",
                    }).events
                  ),
              });
              yield* approvals.awaitApproval(required.approvalId, 100, call.sessionId);
              yield* Effect.promise(() => admin.unsafe(`UPDATE ${t} SET password='${SECRET}'`));
              failed.push(yield* fails(queries.execute(input)));

              const approval = yield* approvals.writes.lookup(writeRequestKey(input)!);
              expect(approval).toMatchObject({
                status: "failed",
              });
              expect(approval?.reason).toContain("A value isn't valid");
              failed.push(yield* fails(queries.execute(input)));

              const { entries } = yield* queries.pageLog({ sessionId: call.sessionId });
              expect(entries.filter((entry) => entry.state === "failed")).toHaveLength(3);

              const events = yield* store.readEvents({
                after: 0,
                upTo: Number.MAX_SAFE_INTEGER,
                sessionId: call.sessionId,
              });

              // Each failed span as the exporters read it: its attributes, events and failure's text.
              const ended = spans.map(({ attributes, events, status }) =>
                [
                  JSON.stringify([[...attributes], events.map(([name]) => name)]),
                  Predicate.isTagged(status, "Ended") && Exit.isFailure(status.exit)
                    ? Cause.pretty(status.exit.cause)
                    : "",
                ].join("\n")
              );

              expect(ended.some((span) => span.includes("isn't valid"))).toBe(true);
              expect(JSON.stringify([failed, approval, entries, events, ended])).not.toContain(
                SECRET
              );
            })
          ).pipe(Effect.provide(layer), Effect.withTracer(tracer))
        );
      } finally {
        await admin.unsafe(`DROP TABLE IF EXISTS ${t}, ${t}_to`);
        await close();
      }
    },
    60_000
  );
