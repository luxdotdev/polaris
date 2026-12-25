import { Effect, Fiber, type Scope } from "effect";
import { CleanupLimits } from "./deadline.ts";

/**
 * Runs `cleanup` in the Daemon's `scope` and waits for it `waitMs` at most (V-5): None past that.
 * It then runs on there with the locks and fences it holds, as it does when its caller goes away.
 */
export const waitBriefly = <A, E, R>(cleanup: Effect.Effect<A, E, R>, scope: Scope.Scope) =>
  Effect.gen(function* () {
    const { waitMs } = yield* CleanupLimits;
    const running = yield* cleanup.pipe(Effect.forkIn(scope, { startImmediately: true }));

    return yield* Fiber.join(running).pipe(Effect.timeoutOption(waitMs));
  });
