/** The real write service over a disposable database: ask, answer and run, as an agent would. */
import { ApprovalDecision, type DataValue, Unsupported } from "@polaris/protocol";
import { Effect, Layer, Predicate, Redacted, Stream } from "effect";
import { DataQueries, DataSources } from "./index.ts";
import { QueryLog } from "./queryLog.ts";
import { approvalLayer, seedDataSession, started } from "./approvals.testing.ts";
import { EventStore } from "../store/EventStore.ts";
import { decideSession } from "../engine/session.ts";
import type { writeFixture } from "./writeFixes.testing.ts";

const serviceLayer = ({ source, connection, url }: ReturnType<typeof writeFixture>) => {
  const unavailable = () => Effect.fail(new Unsupported({ capability: "test" }));

  const sources = Layer.succeed(
    DataSources,
    DataSources.of({
      list: () => Effect.succeed([source]),
      refresh: () => Effect.succeed([source]),
      resolve: () => Effect.succeed({ source, connection, matchUrl: Redacted.make(url) }),
      watch: () => Stream.empty,
      save: unavailable,
      remove: unavailable,
      label: unavailable,
      access: unavailable,
    })
  );

  return DataQueries.layer.pipe(
    Layer.provideMerge(Layer.merge(sources, QueryLog.layer)),
    Layer.provideMerge(approvalLayer())
  );
};

const agent = Effect.fnUntraced(function* (source: string) {
  yield* seedDataSession;
  const queries = yield* DataQueries;
  const store = yield* EventStore;
  const sessionId = started.session.id;

  const input = (sql: string, params: ReadonlyArray<DataValue>) => ({
    sessionId,
    turn: started.turns[0]!.id,
    tool: "execute" as const,
    source,
    sql,
    params,
    reason: "Test write",
    requestId: Bun.hash(JSON.stringify([sql, params])).toString(36),
  });

  /** The card `execute` opens for `sql`, or the DataError it fails with instead. */
  const ask = Effect.fnUntraced(function* (sql: string, params: ReadonlyArray<DataValue> = []) {
    const pending = yield* Effect.orDie(Effect.flip(queries.execute(input(sql, params))));

    if (!Predicate.isTagged(pending, "DataApprovalRequired")) return yield* Effect.fail(pending);
    const model = yield* store.model;

    return model.sessions.get(sessionId)!.pending.get(pending.approvalId)!;
  });

  /** Allows the card and runs the same call again. */
  const allow = Effect.fnUntraced(function* (
    card: Effect.Success<ReturnType<typeof ask>>,
    sql: string,
    params: ReadonlyArray<DataValue> = []
  ) {
    yield* store.commit({
      commandId: null,
      decide: (model) =>
        Effect.succeed(
          decideSession(model.sessions.get(sessionId), {
            type: "approval.respond",
            requestId: card.id,
            decision: ApprovalDecision.cases.Allow.make({ remember: false }),
            resolvedBy: "test",
          }).events
        ),
    });

    return yield* queries.execute(input(sql, params));
  });

  return { ask, allow };
});

export type WriteAgent = Effect.Success<ReturnType<typeof agent>>;

/** Runs `work` with an agent whose writes reach the fixture's database. */
export const withAgent = <A, E>(
  fixture: ReturnType<typeof writeFixture>,
  work: (agent: WriteAgent) => Effect.Effect<A, E>
) =>
  Effect.runPromise(
    Effect.scoped(
      agent(fixture.source.id).pipe(Effect.flatMap(work), Effect.provide(serviceLayer(fixture)))
    )
  );
