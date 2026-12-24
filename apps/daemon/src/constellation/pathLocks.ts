import { Effect, Option, Semaphore } from "effect";
import { canonicalPath } from "../git/WorktreeTracker.ts";

interface Lock {
  readonly key: string;
  readonly semaphore: Semaphore.Semaphore;
  users: number;
}

/** One lock per worktree directory, however its path is spelled; a lock nobody uses is dropped. */
export const pathLocks = () => {
  const locks = new Map<string, Lock>();

  const using = <A, E, R>(path: string, use: (lock: Lock) => Effect.Effect<A, E, R>) =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        const key = canonicalPath(path);
        const lock = locks.get(key) ?? { key, semaphore: Semaphore.makeUnsafe(1), users: 0 };

        lock.users++;
        locks.set(key, lock);

        return lock;
      }),
      use,
      (lock) =>
        Effect.sync(() => {
          lock.users--;

          if (lock.users === 0) locks.delete(lock.key);
        })
    );

  return {
    /** Runs `effect` alone in `path`, after whoever holds it. */
    hold: <A, E, R>(path: string, effect: Effect.Effect<A, E, R>) =>
      using(path, (lock) => lock.semaphore.withPermits(1)(effect)),
    /** Runs `effect` alone in `path`, or gives None at once when someone holds it. */
    tryHold: <A, E, R>(
      path: string,
      effect: Effect.Effect<A, E, R>
    ): Effect.Effect<Option.Option<A>, E, R> =>
      using(path, (lock) => lock.semaphore.withPermitsIfAvailable(1)(effect)),
    /** How many worktrees are held or waited for. */
    size: () => locks.size,
  };
};

export type PathLocks = ReturnType<typeof pathLocks>;
