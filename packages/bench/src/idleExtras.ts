/** Optional setups of the idle scenario, each loaded only when its variable asks for it. */
import { Effect, type Scope } from "effect";
import type { Daemon } from "./daemon.ts";

export interface IdleExtra {
  readonly on: (daemon: Daemon) => Effect.Effect<void, unknown>;
  readonly notes: ReadonlyArray<string>;
}

const none: IdleExtra = { on: () => Effect.void, notes: [] };

/** `POLARIS_BENCH_REMOTE_AGENTS=1`: Remote Agents on, with a local relay (ENG-1186). */
export const idleRemoteAgentsOption: Effect.Effect<IdleExtra, never, Scope.Scope> = Effect.suspend(
  () =>
    process.env.POLARIS_BENCH_REMOTE_AGENTS === "1"
      ? Effect.flatMap(
          Effect.promise(() => import("./idleRemoteAgents.ts")),
          (module) => module.idleRemoteAgents
        )
      : Effect.succeed(none)
);
