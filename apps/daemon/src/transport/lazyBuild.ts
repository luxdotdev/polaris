import { Deferred, Effect, Exit, Scope } from "effect";

/**
 * Runs `build` on first use and keeps its value for good. Concurrent callers share one build,
 * which finishes even if the first of them cancels. A failure reaches everyone who waited on that
 * build and is then forgotten, so the next call builds again. A build that puts anything in a
 * longer-lived scope goes through `cacheScopedBuild`.
 */
export const cacheDaemonBuild = <A, E, R>(build: Effect.Effect<A, E, R>) =>
  Effect.sync((): Effect.Effect<A, E, R> => {
    let current: Deferred.Deferred<A, E> | undefined;

    return Effect.suspend(() => {
      if (current !== undefined) return Deferred.await(current);
      const attempt = Deferred.makeUnsafe<A, E>();
      current = attempt;

      return Effect.onExit(build, (exit) =>
        Effect.sync(() => {
          // Forget a failure before publishing it: a waiter may retry as soon as it wakes.
          if (Exit.isFailure(exit)) current = undefined;
          Deferred.doneUnsafe(attempt, exit);
        })
      );
    }).pipe(Effect.uninterruptible);
  });

/**
 * `cacheDaemonBuild` for a build that owns resources: each attempt gets its own child of `scope`,
 * closed if the attempt fails. A memo map keeps a failed Layer until its scope closes, so a Layer
 * built in the parent scope would fail the same way on every retry.
 */
export const cacheScopedBuild = <A, E, R>(
  scope: Scope.Scope,
  build: (attempt: Scope.Scope) => Effect.Effect<A, E, R>
) =>
  cacheDaemonBuild(
    Effect.flatMap(Scope.fork(scope), (attempt) =>
      Effect.onExit(build(attempt), (exit) =>
        Exit.isFailure(exit) ? Scope.close(attempt, exit) : Effect.void
      )
    )
  );
