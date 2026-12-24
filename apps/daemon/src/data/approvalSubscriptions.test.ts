import { expect, test } from "bun:test";
import { ApprovalDecision, ApprovalRequest, DomainEvent, RequestId } from "@polaris/protocol";
import { Deferred, Effect, Fiber, Layer, Option, Queue, Stream } from "effect";
import { TestClock } from "effect/testing";
import { EventStore } from "../store/EventStore.ts";
import { DataApprovals } from "./approvals.ts";
import { seedDataSession, started } from "./approvals.testing.ts";
import { DataDatabase } from "./database.ts";
import { observeSubscriptions, publishUnrelatedActivity } from "./liveObservers.testing.ts";

const requestId = RequestId.make("watched-data-approval");

const requested = (id: RequestId) =>
  DomainEvent.cases.ApprovalRequested.make({
    request: new ApprovalRequest({
      id,
      sessionId: started.session.id,
      turnId: started.turns[0]!.id,
      kind: "tool",
      title: "Read remote",
      detail: "",
      options: [],
      questions: [],
      openedAt: started.session.createdAt,
      dataSource: {
        sourceId: "remote",
        sourceName: "remote",
        engine: "postgres",
        host: "db.example",
        port: 5432,
        database: "app",
        user: "reader",
      },
    }),
  });

for (const waiting of [false, true])
  test(`approval projection${waiting ? " and waiter" : ""} skip unrelated live items`, () => {
    const reads = { model: 0, events: 0 };
    const waiterReady = Deferred.makeUnsafe<void>();

    const observed = observeSubscriptions((index) =>
      index === 1 ? Deferred.succeed(waiterReady, undefined) : Effect.void
    );

    const counted = Layer.effect(
      EventStore,
      Effect.map(EventStore, (store) => ({
        ...store,
        subscribe: observed.subscribe(store),
        model: Effect.tap(store.model, () => Effect.sync(() => reads.model++)),
        readEvents: (options) =>
          Effect.tap(store.readEvents(options), () => Effect.sync(() => reads.events++)),
      }))
    ).pipe(Layer.provide(EventStore.layerSqlite(":memory:")));

    const layer = DataApprovals.layer.pipe(
      Layer.provideMerge(DataDatabase.layerAt(":memory:")),
      Layer.provideMerge(counted)
    );

    return Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          yield* seedDataSession;
          const store = yield* EventStore;
          const approvals = yield* DataApprovals;
          yield* store.commit({
            commandId: null,
            decide: () => Effect.succeed([requested(requestId)]),
          });
          // A projected change is a barrier after the initial durable sync.
          yield* approvals.changes.pipe(Stream.runHead);

          const waiter = waiting
            ? yield* approvals
                .awaitApproval(requestId, 1000, started.session.id)
                .pipe(Effect.forkScoped)
            : undefined;

          if (waiting) yield* Deferred.await(waiterReady);
          const before = { ...reads };
          const admittedCounts = () => observed.admitted.map((items) => items.length);
          const initial = admittedCounts();
          expect(initial).toHaveLength(waiting ? 2 : 1);

          yield* publishUnrelatedActivity(store);
          expect(admittedCounts()).toEqual(initial);
          expect(reads).toEqual(before);

          const changes = yield* approvals.changes.pipe(Stream.toQueue({ capacity: 1 }));
          yield* Queue.take(changes);
          yield* store.commit({
            commandId: null,
            decide: () => Effect.succeed([requested(RequestId.make("other-approval"))]),
          });
          yield* Queue.take(changes);
          expect(admittedCounts()).toEqual(initial.map((count, i) => count + (i === 0 ? 1 : 0)));
          // Only the projection reads for another request; the waiter stays asleep.
          expect(reads.model - before.model).toBe(1);
          expect(reads.events - before.events).toBe(1);

          yield* store.commit({
            commandId: null,
            decide: () =>
              Effect.succeed([
                DomainEvent.cases.ApprovalResolved.make({
                  sessionId: started.session.id,
                  requestId,
                  decision: ApprovalDecision.cases.Allow.make({ remember: false }),
                  resolvedBy: "test",
                }),
              ]),
          });

          if (waiter) expect(yield* Fiber.join(waiter)).toEqual({ status: "approved" });
          expect(yield* approvals.awaitApproval(requestId, 10, started.session.id)).toEqual({
            status: "approved",
          });
        })
      ).pipe(Effect.provide(layer), Effect.provide(TestClock.layer()))
    );
  });

test("initial sync replays approvals committed before the projection subscribed", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        yield* seedDataSession;
        const store = yield* EventStore;
        yield* store.commit({
          commandId: null,
          decide: () => Effect.succeed([requested(requestId)]),
        });
        yield* Effect.gen(function* () {
          const approvals = yield* DataApprovals;
          expect(yield* Stream.runHead(approvals.changes)).toEqual(Option.some(undefined));
        }).pipe(Effect.provide(DataApprovals.layer));
      })
    ).pipe(
      Effect.provide(DataDatabase.layerAt(":memory:")),
      Effect.provide(EventStore.layerSqlite(":memory:"))
    )
  ));
