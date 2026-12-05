import { expect, test } from "bun:test";
import { AttemptId, CommandId, MessageTarget } from "@polaris/protocol";
import { Effect, Fiber } from "effect";
import { C, CID, HOST, LEAD } from "../../engine/constellation.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { Constellations } from "../service.ts";
import { applyWorkerDelivery, ConstellationDelivery, DeliveryInput } from "./index.ts";
import { pendingInputs } from "./messages.ts";
import { finish, send, setup, wait, world, WORKER } from "./testing.ts";

const TEXT = "Use the v2 feed";

/** A worker whose Session still reads Working after its Harness's Turn ended (ENG-1156). */
const refusingWorld = () => {
  const state = { refused: 0 };

  const w = world(":memory:", {
    refuseSteer: (id) => {
      if (id !== WORKER) return false;
      state.refused++;

      return true;
    },
  });

  return { w, state };
};

test("a steer the worker's Harness refuses is held and starts the worker's next Turn", async () => {
  const { w, state } = refusingWorld();

  await w.run(
    Effect.gen(function* () {
      yield* setup();
      const store = yield* EventStore;
      const delivery = yield* ConstellationDelivery;
      yield* send(WORKER);
      yield* delivery.start();
      yield* (yield* Constellations).command(
        { kind: "session", sessionId: LEAD },
        CommandId.make("steer"),
        C.Message.make({
          constellationId: CID,
          target: MessageTarget.cases.Worker.make({ attemptId: AttemptId.make("a1") }),
          text: TEXT,
        })
      );
      yield* wait(() => Effect.succeed(state.refused > 0));

      const pending = pendingInputs((yield* store.model).constellations.get(CID)!);
      expect(pending.map((i) => i.sessionId)).toEqual([WORKER]);
      expect(w.steers).toEqual([]);

      yield* finish(WORKER);
      yield* wait(() => Effect.succeed(w.turns.length === 1));

      expect(w.turns[0]!.sessionId).toBe(WORKER);
      expect(w.prompts[0]).toContain(TEXT);
      expect(w.steers).toEqual([]);
      expect(pendingInputs((yield* store.model).constellations.get(CID)!)).toEqual([]);
    })
  );
});

test("a remote worker records a refused steer's receipt only once its next Turn takes it", async () => {
  const { w, state } = refusingWorld();

  await w.run(
    Effect.gen(function* () {
      yield* setup();
      const store = yield* EventStore;
      yield* send(WORKER);

      const fiber = yield* applyWorkerDelivery(
        {
          id: "remote-steer",
          ownerHostId: HOST,
          workerHostId: HOST,
          constellationId: CID,
          attemptId: AttemptId.make("a1"),
          sessionId: WORKER,
          input: DeliveryInput.Turn({ text: TEXT, cause: "message" }),
        },
        () => Effect.void
      ).pipe(Effect.forkChild);

      yield* wait(() => Effect.succeed(state.refused > 0));
      expect(yield* store.hasCommandReceipt(CommandId.make("remote-steer"))).toBe(false);

      yield* finish(WORKER);
      yield* Fiber.join(fiber);

      expect(w.prompts).toEqual([TEXT]);
      expect(w.steers).toEqual([]);
      expect(yield* store.hasCommandReceipt(CommandId.make("remote-steer"))).toBe(true);
    })
  );
});
