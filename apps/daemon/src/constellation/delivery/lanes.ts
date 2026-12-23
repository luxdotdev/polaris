import type { SessionId } from "@polaris/protocol";
import { Cause, Deferred, Effect, type Scope } from "effect";

type Job = Effect.Effect<void>;

/** A failed delivery is logged and tried again, reading its state afresh; an interrupted one ends. */
const persistently = (job: Effect.Effect<void, unknown>): Job =>
  job.pipe(
    Effect.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Effect.void
        : Effect.logError("Constellation delivery failed; trying again", cause).pipe(
            Effect.andThen(Effect.sleep("1 second")),
            Effect.andThen(Effect.suspend(() => persistently(job)))
          )
    )
  );

/**
 * One queue per recipient Session, so a Harness that is slow to open or submit holds back only what
 * is addressed to it (ENG-1322). Jobs run in the order of their first submission.
 */
export const deliveryLanes = (scope: Scope.Scope) => {
  const lanes = new Map<SessionId, Map<string, Job>>();
  let waiters: Array<Deferred.Deferred<void>> = [];

  const drain = Effect.fnUntraced(function* (sessionId: SessionId, queue: Map<string, Job>) {
    while (true) {
      const [next] = queue;

      // No yield between finding the queue empty and closing it, so a submission is never lost.
      if (next === undefined) {
        lanes.delete(sessionId);
        break;
      }

      queue.delete(next[0]);
      yield* next[1];
    }

    if (lanes.size > 0) return;
    const idle = waiters;
    waiters = [];

    for (const waiter of idle) Deferred.doneUnsafe(waiter, Effect.void);
  });

  return {
    /** Returns at once. A job already queued under `key` stands for this one; one running does not. */
    submit: (sessionId: SessionId, key: string, job: Effect.Effect<void, unknown>) =>
      Effect.suspend(() => {
        const queue = lanes.get(sessionId);

        if (queue !== undefined) {
          if (!queue.has(key)) queue.set(key, persistently(job));

          return Effect.void;
        }

        const opened = new Map([[key, persistently(job)]]);
        lanes.set(sessionId, opened);

        return drain(sessionId, opened).pipe(Effect.forkIn(scope), Effect.asVoid);
      }),
    /** Waits until no lane has work, including what the finished jobs submitted. */
    idle: Effect.suspend(() => {
      if (lanes.size === 0) return Effect.void;
      const waiter = Deferred.makeUnsafe<void>();
      waiters.push(waiter);

      return Deferred.await(waiter);
    }),
  };
};
