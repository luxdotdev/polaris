import { expect, test } from "bun:test";
import {
  ConstellationId,
  ConstellationSettings,
  ConstellationStreamItem,
  DomainEvent,
  PlanOperation,
  Sequence,
  SessionId,
  type ConstellationStreamItem as StreamItem,
} from "@polaris/protocol";
import { Deferred, Effect, Fiber, Predicate, Stream } from "effect";
import type { ConstellationBinding } from "../engine/constellation.inputs.ts";
import { B, C, CID, LEAD, WS, ctx, draft, task } from "../engine/constellation.testing.ts";
import { decideConstellation } from "../engine/constellation.ts";
import { EventStore } from "../store/EventStore.ts";
import { session as fixtureSession } from "./delivery/testing.ts";
import { subscribeConstellation } from "./streams.ts";
import { ONE, SR1, SR2, sweepingEvents, TWO } from "./sweeps/testing.ts";

const OTHER = ConstellationId.make("c2");

const OTHER_LEAD = SessionId.make("other-lead");

const start = (id: ConstellationId, lead: SessionId) =>
  decideConstellation(
    undefined,
    C.Plan.make({
      constellationId: id,
      start: {
        name: id,
        workspaceId: WS,
        leadSessionId: lead,
        settings: ConstellationSettings.make({}),
      },
      operations: [PlanOperation.cases.Add.make({ task: task() })],
    }),
    ctx()
  ).events;

/** Commits `id`'s next Plan: a fresh one, or task B added to the one in the store. */
const plan = (id: ConstellationId, lead: SessionId) =>
  Effect.gen(function* () {
    const store = yield* EventStore;
    const record = (yield* store.model).constellations.get(id);

    const events =
      record === undefined
        ? start(id, lead)
        : decideConstellation(
            record,
            C.Plan.make({
              constellationId: id,
              operations: [PlanOperation.cases.Add.make({ task: task(B) })],
            }),
            ctx()
          ).events;

    expect(events.length).toBeGreaterThan(0);
    yield* store.commit({ commandId: null, decide: () => Effect.succeed(events) });
  });

const eventsOf = (items: ReadonlyArray<StreamItem>) =>
  items.flatMap((item) =>
    ConstellationStreamItem.guards.Event(item) ? [item.envelope.event.constellationId] : []
  );

const firstLiveEvent =
  (ready: Deferred.Deferred<Sequence>) => (stream: ReturnType<typeof subscribeConstellation>) =>
    stream.pipe(
      Stream.tap((item) =>
        ConstellationStreamItem.guards.Synchronized(item)
          ? Deferred.succeed(ready, item.sequence).pipe(Effect.asVoid)
          : Effect.void
      ),
      Stream.filter(ConstellationStreamItem.guards.Event),
      Stream.take(1),
      Stream.runCollect
    );

test("a Constellation's stream replays and follows only its own events", async () => {
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const store = yield* EventStore;
        yield* plan(CID, LEAD);
        yield* plan(OTHER, OTHER_LEAD);
        yield* plan(OTHER, OTHER_LEAD);
        const cut = Sequence.make((yield* store.model).sequence);

        const replayed = yield* subscribeConstellation(
          store,
          { kind: "user" },
          CID,
          Sequence.make(0)
        ).pipe(
          Stream.takeUntil((item) => ConstellationStreamItem.guards.Synchronized(item)),
          Stream.runCollect
        );

        expect(eventsOf(replayed).length).toBeGreaterThan(0);
        expect(new Set(eventsOf(replayed))).toEqual(new Set([CID]));

        const ready = yield* Deferred.make<Sequence>();

        const live = yield* subscribeConstellation(store, { kind: "user" }, CID, cut).pipe(
          firstLiveEvent(ready),
          Effect.forkScoped
        );

        const synchronized = yield* Deferred.await(ready);
        expect(synchronized).toBe(cut);
        yield* plan(ConstellationId.make("c3"), SessionId.make("third-lead"));
        yield* plan(CID, LEAD);

        const items = yield* Fiber.join(live);
        expect(eventsOf(items)).toEqual([CID]);
        expect(items[0]?.envelope.sequence).toBeGreaterThan(synchronized);
      })
    ).pipe(Effect.provide(EventStore.layerSqlite(":memory:")))
  );
});

const NOTE = "Checking the export route's tenant id";

/** A pair's worker reports progress, as the real decider commits it. */
const progress = (session: SessionId, attempt: string, note: string) =>
  Effect.gen(function* () {
    const store = yield* EventStore;
    const record = (yield* store.model).constellations.get(CID);
    const taskId = attempt === "w1" ? SR1 : SR2;

    const decision = decideConstellation(
      record,
      C.WorkerProgress.make({
        constellationId: CID,
        attemptId: draft(taskId, attempt).id,
        note,
        completed: null,
        total: null,
        waiting: null,
      }),
      ctx({ binding: { kind: "session", sessionId: session } })
    );

    expect(decision.rejection).toBeNull();
    yield* store.commit({ commandId: null, decide: () => Effect.succeed(decision.events) });
  });

const notesOf = (items: ReadonlyArray<StreamItem>) =>
  items.flatMap((item) => {
    if (ConstellationStreamItem.guards.Snapshot(item)) return item.progress.map((p) => p.note);

    return ConstellationStreamItem.guards.Event(item) &&
      Predicate.isTagged(item.envelope.event, "AttemptProgressed")
      ? [item.envelope.event.note]
      : [];
  });

test("a pair's worker's stream carries its own progress and none of its sibling pair's, in a snapshot, a replay or live", async () => {
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const store = yield* EventStore;

        yield* store.commit({
          commandId: null,
          decide: () =>
            Effect.succeed([
              ...[LEAD, ONE, TWO].map((id) =>
                DomainEvent.cases.SessionCreated.make({ session: fixtureSession(id) })
              ),
              ...sweepingEvents(),
            ]),
        });
        yield* progress(ONE, "w1", NOTE);
        yield* progress(TWO, "w2", "Mine");
        const cut = Sequence.make((yield* store.model).sequence);

        const head = (binding: ConstellationBinding, after: Sequence | null) =>
          subscribeConstellation(store, binding, CID, after).pipe(
            Stream.takeUntil((item) => ConstellationStreamItem.guards.Synchronized(item)),
            Stream.runCollect,
            Effect.map(notesOf)
          );

        const pair: ConstellationBinding = { kind: "session", sessionId: TWO };

        expect(yield* head(pair, null)).toEqual(["Mine"]);
        expect(yield* head(pair, Sequence.make(0))).toEqual(["Mine"]);
        // The user, and so the Desktop App, is sent both.
        expect(yield* head({ kind: "user" }, null)).toEqual([NOTE, "Mine"]);
        expect(yield* head({ kind: "user" }, Sequence.make(0))).toEqual([NOTE, "Mine"]);

        const ready = yield* Deferred.make<Sequence>();

        const live = yield* subscribeConstellation(store, pair, CID, cut).pipe(
          firstLiveEvent(ready),
          Effect.forkScoped
        );

        const synchronized = yield* Deferred.await(ready);
        expect(synchronized).toBe(cut);
        yield* progress(ONE, "w1", `${NOTE}, again`);
        yield* progress(TWO, "w2", "Mine, again");

        const items = yield* Fiber.join(live);
        expect(notesOf(items)).toEqual(["Mine, again"]);
        expect(items[0]?.envelope.sequence).toBeGreaterThan(synchronized);
      })
    ).pipe(Effect.provide(EventStore.layerSqlite(":memory:")))
  );
});
