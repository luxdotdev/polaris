import type { SessionId } from "@polaris/protocol";
import { Context, Effect, Layer } from "effect";
import { Engine, EngineConfig } from "../../engine/Engine.ts";
import {
  fakeServices,
  type Fakes,
  type FakeDriver,
  pendingReviewCheckoutGit,
} from "../../engine/testing.ts";
import { engineDeliveryLayer } from "../delivery/engine.ts";
import { EventStore } from "../../store/EventStore.ts";
import { observeSessionWaits } from "./sessionWait.testing.ts";

export class InputWaits extends Context.Service<
  InputWaits,
  (sequence?: number) => Effect.Effect<void>
>()("polaris/test/constellation/InputWaits") {}

export const inputWaitsLayer = (sessionId: SessionId) =>
  Layer.effectContext(
    Effect.gen(function* () {
      const observed = yield* observeSessionWaits(yield* EventStore, sessionId, "input");

      return Context.make(EventStore, observed.store).pipe(Context.add(InputWaits, observed.after));
    })
  );

export const inputQueueWorld = (fakes: Fakes, driver: FakeDriver) => {
  const engine = Engine.layer.pipe(
    Layer.provide(fakeServices(fakes, [driver])),
    Layer.provide(pendingReviewCheckoutGit),
    Layer.provide(
      Layer.succeed(EngineConfig)({ idleTimeout: "1 hour", checkpointSweepInterval: null })
    )
  );

  return { driver, layer: engineDeliveryLayer.pipe(Layer.provideMerge(engine)) };
};
