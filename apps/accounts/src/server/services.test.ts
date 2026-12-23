import { expect, test } from "bun:test";
import { Deferred, Effect, Exit, Scope } from "effect";
import { ShareChanges } from "./services.ts";

/** A person's session events, counting who still listens. */
class CountedTarget extends EventTarget {
  listeners = 0;

  override addEventListener(...args: Parameters<EventTarget["addEventListener"]>) {
    this.listeners += 1;
    super.addEventListener(...args);
  }

  override removeEventListener(...args: Parameters<EventTarget["removeEventListener"]>) {
    this.listeners -= 1;
    super.removeEventListener(...args);
  }
}

test("a Share's polls stop listening when the last one ends without a change (V-509)", async () => {
  const people = new CountedTarget();
  const changes = ShareChanges.make(people);

  await Effect.runPromise(
    Effect.gen(function* () {
      const first = yield* Scope.make();
      const second = yield* Scope.make();
      const poll = changes.next("share", "alex");
      yield* poll.pipe(Scope.provide(first));
      const signal = yield* poll.pipe(Scope.provide(second));

      yield* Scope.close(first, Exit.void);
      expect(people.listeners).toBe(1);
      // The poll still waiting hears the sign-out.
      people.dispatchEvent(new Event("alex"));
      expect(yield* Deferred.isDone(signal)).toBe(true);
      expect(people.listeners).toBe(0);

      // A poll that outlives the change it heard leaves the next one's listener alone.
      const third = yield* Scope.make();
      yield* poll.pipe(Scope.provide(third));
      yield* Scope.close(second, Exit.void);
      expect(people.listeners).toBe(1);
      yield* Scope.close(third, Exit.void);
      expect(people.listeners).toBe(0);
    })
  );
});
