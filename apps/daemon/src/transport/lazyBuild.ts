import { Effect } from "effect";

/** Protect publication of the cached Exit as well as construction (ADR 0031). */
export const cacheDaemonBuild = <A, E, R>(build: Effect.Effect<A, E, R>) =>
  Effect.cached(build).pipe(Effect.map((load) => load.pipe(Effect.uninterruptible)));
