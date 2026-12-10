/** Only writes to the same target queue together; idle targets retain no lock. */
import { Effect, Semaphore } from "effect";

export function targetLocks() {
  const locks = new Map<string, { semaphore: Semaphore.Semaphore; users: number }>();

  // Counted and released as one bracket: an interrupt can't land between the count and its release.
  const withLock = <A, E>(key: string, work: Effect.Effect<A, E>) =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        let lock = locks.get(key);

        if (!lock) {
          // Created without yielding, so a concurrent cold caller finds this lock rather than making its own.
          lock = { semaphore: Semaphore.makeUnsafe(1), users: 0 };
          locks.set(key, lock);
        }

        lock.users++;

        return lock;
      }),
      (lock) => lock.semaphore.withPermits(1)(work),
      (lock) =>
        Effect.sync(() => {
          if (--lock.users === 0) locks.delete(key);
        })
    );

  /** Targets that hold a lock now: zero once every write has settled. */
  return Object.assign(withLock, { held: () => locks.size });
}
