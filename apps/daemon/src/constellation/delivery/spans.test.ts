/** Self-Traces show the work a delivery pass did, not every pass (ENG-1333). */
import { expect, test } from "bun:test";
import { AttemptId, CommandId, MessageTarget } from "@polaris/protocol";
import { Effect } from "effect";
import { C, CID, HOST } from "../../engine/constellation.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { spansOf } from "../../traces/self/testing.ts";
import { InspectionRunner } from "../inspection/runner.ts";
import { ConstellationOwner } from "../runtime.ts";
import { Constellations } from "../service.ts";
import { deliverLocalInput } from "./local.ts";
import { pendingInputs } from "./messages.ts";
import { finish, send, setup, WORKER, world } from "./testing.ts";

/** How many deliveries `effect` traced. */
const deliveries = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  spansOf(effect).pipe(
    Effect.map(
      (spans) => spans.filter((span) => span.name === "Constellation.deliverLocalInput").length
    )
  );

test("an input held by a working Turn traces no delivery until it reaches the Harness", async () => {
  const w = world(":memory:", { canSteer: false });
  await w.run(
    Effect.gen(function* () {
      yield* setup();
      yield* send(WORKER, "Working");
      yield* (yield* Constellations).command(
        { kind: "user" },
        CommandId.make("message"),
        C.Message.make({
          constellationId: CID,
          target: MessageTarget.cases.Worker.make({ attemptId: AttemptId.make("a1") }),
          text: "Check the result.",
        })
      );
      const store = yield* EventStore;
      const input = pendingInputs((yield* store.model).constellations.get(CID)!)[0]!;
      const deliver = deliverLocalInput(CID, input, false);

      expect(yield* deliveries(deliver)).toBe(0);
      expect(w.turns).toEqual([]);
      yield* finish(WORKER);
      expect(yield* deliveries(deliver)).toBe(1);
      expect(w.turns).toHaveLength(1);
    }).pipe(Effect.provideService(ConstellationOwner, HOST))
  );
});

test("an Inspection refresh with nothing to do traces nothing", async () => {
  await world(":memory:", { inspections: true }).run(
    Effect.gen(function* () {
      yield* setup();
      expect(yield* spansOf((yield* InspectionRunner).refresh(CID))).toEqual([]);
    })
  );
});
