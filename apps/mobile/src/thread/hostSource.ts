/**
 * The thread's source on a Host's shared connection (`src/runtime`): feeds
 * reopen after a drop, but a command for the current Turn must not wait.
 */
import { Effect } from "effect";
import type { HostConnection, LiveHost } from "../runtime/hostConnection.ts";
import { teammateThreadSource } from "../shared/source.ts";
import {
  daemonThreadSource,
  type ThreadClient,
  type ThreadLiveSource,
  type ThreadSource,
} from "./source.ts";

export const liveSourceOf = (connection: HostConnection): ThreadLiveSource => ({
  current: () => connection.live()?.client ?? null,
  next: (minEpoch) =>
    Effect.callback<{ readonly epoch: number; readonly client: ThreadClient }>((resume) => {
      const check = () => {
        const live = connection.live();

        if (live === null || live.epoch < minEpoch) return false;
        resume(Effect.succeed({ epoch: live.epoch, client: live.client }));

        return true;
      };

      if (check()) return;

      const stop = connection.subscribe(() => {
        if (check()) stop();
      });

      return Effect.sync(stop);
    }),
});

/** A Teammate's connection gets the shared source: only what a Share allows. */
export const hostThreadSource = (connection: HostConnection, live: LiveHost): ThreadSource =>
  connection.teammate === null
    ? daemonThreadSource({
        live: liveSourceOf(connection),
        capabilities: new Set(live.capabilities),
      })
    : teammateThreadSource(liveSourceOf(connection), new Set(live.capabilities));
