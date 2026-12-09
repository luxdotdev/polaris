import { Effect, type Fiber, Scope } from "effect";

/** Start at most one scoped fiber, cancelling its pending sleep or subscription when disabled. */
export const consentActivity = Effect.fnUntraced(function* (work: Effect.Effect<void>) {
  const scope = yield* Scope.Scope;
  const run = Effect.runSyncWith(yield* Effect.context<never>());
  let active: Fiber.Fiber<void> | undefined;

  return (enabled: boolean) => {
    if (enabled) {
      active ??= run(Effect.forkIn(work, scope, { startImmediately: true }));
    } else {
      active?.interruptUnsafe();
      active = undefined;
    }
  };
});
