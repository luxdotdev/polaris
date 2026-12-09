import { expect, test } from "bun:test";
import { DomainEvent, MessageTarget, Sequence, watchTriggered } from "@polaris/protocol";
import { Effect, Predicate } from "effect";
import { TestClock } from "effect/testing";
import { C, CID } from "../../engine/constellation.testing.ts";
import { notifier } from "../../mcp/sessions/notify.ts";
import { EventStore } from "../../store/EventStore.ts";
import { ConstellationDelivery } from "../delivery/index.ts";
import { finish, send, world } from "../delivery/testing.ts";
import { clock, commandId, LEAD, NAV, navigated } from "../delivery/watch.testing.ts";
import { Constellations } from "../service.ts";

test("direct notify cannot bypass the Navigator from its Lead or a routine Watch Turn", async () => {
  const w = world();
  await w.run(
    Effect.gen(function* () {
      yield* navigated;
      const store = yield* EventStore;
      const delivery = yield* ConstellationDelivery;
      yield* delivery.start();
      yield* finish(LEAD, "completed", yield* clock);
      yield* (yield* Constellations).command(
        { kind: "session", sessionId: LEAD },
        commandId(),
        C.Message.make({
          constellationId: CID,
          target: MessageTarget.cases.Navigator.make({}),
          text: "Look at this when ready.",
        })
      );
      yield* TestClock.adjust(2001);
      yield* delivery.flush();
      expect(w.turns.filter((turn) => watchTriggered(turn.trigger))).toHaveLength(1);
      const { notify } = notifier(store);
      const input = { title: "Internal", body: "Not a user decision" };

      yield* notify(LEAD, input, commandId());
      yield* notify(NAV, input, commandId());
      const { sequence } = yield* store.model;

      const events = yield* store.readEvents({
        after: 0,
        upTo: sequence,
        sessionId: null,
        eventTypes: ["SessionNotified"],
      });

      expect(events).toEqual([]);
    })
  );
});

test("notify cannot bypass message_user on a user-started Navigator Turn", async () => {
  await world().run(
    Effect.gen(function* () {
      yield* navigated;
      yield* send(NAV, "How is the work going?");
      const store = yield* EventStore;
      yield* notifier(store).notify(
        NAV,
        { title: "Update", body: "Direct notification" },
        commandId()
      );
      const { sequence } = yield* store.model;

      expect(
        yield* store.readEvents({
          after: 0,
          upTo: sequence,
          sessionId: NAV,
          eventTypes: ["SessionNotified"],
        })
      ).toEqual([]);
    })
  );
});

test("Host replay sees Navigator attachment and release in order", async () => {
  await world().run(
    Effect.gen(function* () {
      yield* navigated;
      const store = yield* EventStore;
      const atAttachment = (yield* store.model).sequence;
      yield* store.commit({
        commandId: null,
        decide: (model) => {
          const record = model.constellations.get(CID);

          if (record === undefined) return Effect.die("missing graph");

          return Effect.succeed([
            DomainEvent.cases.NavigatorReleased.make({
              constellationId: CID,
              revision: record.graph.revision + 1,
              sessionId: NAV,
              reason: "canceled",
            }),
          ]);
        },
      });

      const events = yield* store.readEvents({
        after: Sequence.make(0),
        upTo: (yield* store.model).sequence,
        sessionId: null,
      });

      const changes = events.filter(
        (e) =>
          Predicate.isTagged(e.event, "NavigatorAttached") ||
          Predicate.isTagged(e.event, "NavigatorReleased")
      );

      expect(changes.map(({ event }) => event._tag)).toEqual([
        "NavigatorAttached",
        "NavigatorReleased",
      ]);
      expect(changes[0]!.sequence).toBeLessThanOrEqual(atAttachment);
      expect(changes[1]!.sequence).toBeGreaterThan(atAttachment);
    })
  );
});
