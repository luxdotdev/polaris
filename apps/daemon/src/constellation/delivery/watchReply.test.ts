import { expect, test } from "bun:test";
import {
  ConstellationEvent,
  DomainEvent,
  MessageTarget,
  type TurnId,
  TurnItem,
  watchTriggered,
} from "@polaris/protocol";
import { Clock, Effect, Predicate } from "effect";
import { TestClock } from "effect/testing";
import { C, CID, HOST } from "../../engine/constellation.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { commandId, LEAD, NAV, navigator, seed, start } from "../navigator/navigator.testing.ts";
import { ConstellationOwner } from "../runtime.ts";
import { Constellations } from "../service.ts";
import { ConstellationDelivery, ConstellationSessionEffects } from "./index.ts";
import { deliverLocalInput } from "./local.ts";
import { pendingInputs } from "./messages.ts";
import { finish, wait, world } from "./testing.ts";

const finishReply = Effect.fnUntraced(function* (turnId: TurnId, silent = false) {
  const store = yield* EventStore;

  if (!silent)
    yield* store.commit({
      commandId: null,
      decide: () =>
        Effect.succeed([
          DomainEvent.cases.TurnItemCompleted.make({
            sessionId: LEAD,
            turnId,
            subagentId: null,
            item: TurnItem.cases.AssistantMessage.make({ id: "reply", text: "All results match." }),
          }),
        ]),
    });

  const now = yield* Clock.currentTimeMillis;
  yield* finish(LEAD, "completed", new Date(now).toISOString());
});

const replySetup = Effect.gen(function* () {
  yield* seed;
  const store = yield* EventStore;
  const graphs = yield* Constellations;
  yield* graphs.command(navigator, commandId("plan"), start());
  const [working] = (yield* store.model).sessions.get(LEAD)!.turns;

  if (working === undefined) throw new Error("No working Lead Turn");

  yield* graphs.command(
    navigator,
    commandId("message"),
    C.Message.make({
      constellationId: CID,
      target: MessageTarget.cases.Lead.make({}),
      text: "Check the result.",
    })
  );
  const record = (yield* store.model).constellations.get(CID)!;
  const [input] = pendingInputs(record);

  if (input === undefined) throw new Error("No queued Navigator input");

  return { store, working, input, revision: record.graph.revision };
});

const expectReplyWatch = Effect.fnUntraced(function* (
  w: ReturnType<typeof world>,
  turnId: TurnId,
  silent = false
) {
  const delivery = yield* ConstellationDelivery;
  yield* delivery.start();
  yield* TestClock.adjust(2_000);
  yield* delivery.flush();

  const watches = w.turns.filter((turn) => turn.sessionId === NAV && watchTriggered(turn.trigger));
  expect(watches.map((turn) => turn.trigger)).toMatchObject([{ leadTurnIds: [turnId] }]);
  expect(watches[0]?.prompt).toContain(
    silent ? "The Lead ended without a message." : "All results match."
  );
});

test.each([
  { receipt: "before", silent: false },
  { receipt: "after", silent: false },
  { receipt: "after", silent: true },
] as const)(
  "a Navigator input wakes it when the receipt lands $receipt the Lead Turn end (silent: $silent)",
  async ({ receipt, silent }) => {
    const w = world();
    await w.run(
      Effect.gen(function* () {
        const { store, working, input } = yield* replySetup;
        yield* TestClock.setTime(Date.parse(working.startedAt) + 1);
        yield* wait(() => Effect.sync(() => Date.now() > Date.parse(working.startedAt)));
        const effects = yield* ConstellationSessionEffects;

        const steer: ConstellationSessionEffects["Service"]["steer"] = (id, text, turnId) =>
          effects.steer(id, text, turnId).pipe(
            Effect.tap((accepted) =>
              accepted && receipt === "after"
                ? finishReply(working.id, silent).pipe(Effect.orDie)
                : Effect.void
            ),
            Effect.provideService(EventStore, store)
          );

        yield* deliverLocalInput(CID, input).pipe(
          Effect.provideService(ConstellationOwner, HOST),
          Effect.provideService(ConstellationSessionEffects, { ...effects, steer })
        );

        if (receipt === "before") yield* finishReply(working.id);
        yield* expectReplyWatch(w, working.id, silent);
        expect(w.steers).toHaveLength(1);

        const envelopes = yield* store.readConstellationEvents({
          constellationId: CID,
          after: 0,
          upTo: Number.MAX_SAFE_INTEGER,
        });

        const delivered = envelopes.find((e) =>
          Predicate.isTagged(e.event, "WorkerInputDelivered")
        );

        expect(delivered?.event).toMatchObject({ sessionId: LEAD, turnId: working.id });
      })
    );
  }
);

test("a legacy receipt without a Turn ID still wakes the Navigator by Lead Turn start time", async () => {
  const w = world();
  await w.run(
    Effect.gen(function* () {
      const { store, working, input, revision } = yield* replySetup;
      yield* TestClock.setTime(Date.parse(working.startedAt) + 1);
      yield* store.commit({
        commandId: null,
        decide: () =>
          Effect.succeed([
            ConstellationEvent.cases.WorkerInputDelivered.make({
              constellationId: CID,
              revision: revision + 1,
              id: input.id,
              sessionId: LEAD,
              at: working.startedAt,
            }),
          ]),
      });
      yield* finishReply(working.id);
      yield* expectReplyWatch(w, working.id);
    })
  );
});
