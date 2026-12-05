import { expect, test } from "bun:test";
import {
  type Capability,
  type ConstellationEvent,
  CheckReceipt,
  ConstellationStreamItem,
  type DomainEvent,
  ExitCondition,
  Sequence,
} from "@polaris/protocol";
import { Effect, Stream } from "effect";
import { CID } from "../../engine/constellation.testing.ts";
import { eventCapability } from "../../store/eventCapability.ts";
import { EventStore } from "../../store/EventStore.ts";
import { subscribeConstellation } from "../streams.ts";
import { firstRound } from "./loop.testing.ts";

const seen = (capabilities: ReadonlyArray<Capability>, after: number | null) =>
  Effect.gen(function* () {
    const store = yield* EventStore;

    const items = yield* subscribeConstellation(
      store,
      { kind: "user" },
      CID,
      after === null ? null : Sequence.make(after),
      undefined,
      undefined,
      (event) => {
        const needed = eventCapability(event);

        return needed === null || capabilities.includes(needed);
      }
    ).pipe(
      Stream.takeUntil((item) => ConstellationStreamItem.guards.Synchronized(item)),
      Stream.runCollect
    );

    return {
      pending: items.flatMap((item) =>
        ConstellationStreamItem.guards.Snapshot(item)
          ? item.constellation.pendingNotifications.map((n) => n.item._tag)
          : []
      ),
      events: items.flatMap((item) =>
        ConstellationStreamItem.guards.Event(item) ? [item.envelope.event._tag] : []
      ),
    };
  });

test("a Client without constellation.loops is sent no Loop event and no Loop notification", async () => {
  // A checks Loop whose first Round failed a check: Round 2 started and the Lead is told.
  const { events, record, planned } = firstRound(ExitCondition.cases.Checks.make({}), [
    CheckReceipt.cases.Reported.make({ label: "lint", text: "31 errors", exitCode: 1 }),
  ]);

  const loopEvents: ReadonlyArray<ConstellationEvent["_tag"]> = ["LoopChecked", "LoopRoundStarted"];

  expect(record.graph.loops[0]).toMatchObject({ round: 2, status: "running" });

  await Effect.runPromise(
    Effect.gen(function* () {
      const store = yield* EventStore;

      const commit = (batch: ReadonlyArray<DomainEvent>) =>
        store.commit({ commandId: null, decide: () => Effect.succeed([...batch]) });

      yield* commit(events.slice(0, planned));
      const cut = (yield* store.model).sequence;
      yield* commit(events.slice(planned));

      const old = yield* seen(["constellation"], null);
      const current = yield* seen(["constellation", "constellation.loops"], null);

      expect(current.pending).toContain("Loop");
      expect(old.pending).toEqual(current.pending.filter((tag) => tag !== "Loop"));

      const oldReplay = yield* seen(["constellation"], cut);
      const replay = yield* seen(["constellation", "constellation.loops"], cut);

      expect(loopEvents.filter((tag) => !replay.events.includes(tag))).toEqual([]);
      expect(oldReplay.events.filter((tag) => loopEvents.includes(tag))).toEqual([]);
      expect(oldReplay.events).toContain("AttemptAccepted");
    }).pipe(Effect.provide(EventStore.layerSqlite(":memory:")))
  );
});
