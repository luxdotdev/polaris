import type { SessionId } from "@polaris/protocol";
import { Context, Effect, Layer, Queue } from "effect";
import { SessionInputContended } from "../../engine/sessionBoundary.ts";
import { EventStore } from "../../store/EventStore.ts";
import { observeSessionWaits } from "./sessionWait.testing.ts";

export class SessionBoundaryWaits extends Context.Service<
  SessionBoundaryWaits,
  { startup: Effect.Effect<void>; input: Effect.Effect<void>; contended: Effect.Effect<void> }
>()("polaris/test/constellation/SessionBoundaryWaits") {}

export const sessionBoundaryWaitsLayer = (sessionId: SessionId) =>
  Layer.effectContext(
    Effect.gen(function* () {
      const startup = yield* observeSessionWaits(yield* EventStore, sessionId, "startup");
      const input = yield* observeSessionWaits(startup.store, sessionId, "input");
      const followers = yield* Queue.unbounded<void>();

      return Context.make(EventStore, input.store).pipe(
        Context.add(SessionBoundaryWaits, {
          startup: startup.after(),
          input: input.after(),
          contended: Queue.take(followers),
        }),
        Context.add(SessionInputContended, (id) =>
          id === sessionId ? Queue.offer(followers, undefined).pipe(Effect.asVoid) : Effect.void
        )
      );
    })
  );
