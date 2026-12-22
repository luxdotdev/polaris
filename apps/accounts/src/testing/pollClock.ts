import type { PollTiming } from "../server/pollClock.ts";

/** A long-poll clock that stands still: a parked poll wakes for a change, or on `recheck`. */
export const heldPollClock = () => {
  const now = Date.now();
  const parked = new Set<() => void>();
  const waiting: Array<{ readonly count: number; readonly resolve: () => void }> = [];

  const timing: PollTiming = {
    now: () => now,
    after: (_ms, wake) => {
      parked.add(wake);

      for (const { count, resolve } of waiting) if (parked.size >= count) resolve();

      return () => parked.delete(wake);
    },
  };

  return {
    timing,
    /** Resolves once `count` polls are listening for a change. */
    parked: (count = 1) => {
      const { promise, resolve } = Promise.withResolvers<void>();

      if (parked.size >= count) resolve();
      else waiting.push({ count, resolve });

      return promise;
    },
    /** The parked polls' recheck interval passes. */
    recheck: () => {
      for (const wake of Array.from(parked)) wake();
    },
  };
};
