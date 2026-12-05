/** System load and the worker cap it leaves (ENG-1154): under load, slots wait instead of time out. */
import { availableParallelism, loadavg } from "node:os";
import { Context, Effect, Option } from "effect";

/** The Host's one-minute load average and its cores; tests provide their own. */
export class HostLoad extends Context.Service<
  HostLoad,
  { readonly sample: () => { readonly load: number; readonly cores: number } }
>()("polaris/daemon/resources/HostLoad") {}

/** The OS's own load: what the Daemon provides (`transport/lazy.ts`); 0 on Windows, so no backoff. */
export const osHostLoad = HostLoad.of({
  sample: () => ({ load: loadavg()[0] ?? 0, cores: availableParallelism() }),
});

const unloaded = HostLoad.of({ sample: () => ({ load: 0, cores: 1 }) });

/** The provided `HostLoad`; without one (tests), the Host is never under load. */
export const hostLoad = Effect.map(
  Effect.serviceOption(HostLoad),
  Option.getOrElse(() => unloaded)
);

/** How often worker waiters held back by load look again; only runs while one is held. */
export const LOAD_RECHECK_MS = 5000;

/** Load per core below which a shrunk cap is restored; it shrinks only above 1.0, so it can't flap. */
export const LOAD_RESTORE = 0.85;

export interface LoadCap {
  readonly cap: number;
  readonly shrunk: boolean;
}

/**
 * The worker cap at this load. It shrinks once load passes the cores, in proportion (twice the
 * cores halves it) and by at least one slot, never below one; it is restored below `LOAD_RESTORE`.
 */
export const capUnderLoad = (
  cap: number,
  load: number,
  cores: number,
  shrunk: boolean
): LoadCap => {
  const under = cores > 0 && (shrunk ? load >= cores * LOAD_RESTORE : load > cores);

  if (!under) return { cap, shrunk: false };

  return { cap: Math.max(1, Math.min(cap - 1, Math.floor((cap * cores) / load))), shrunk: true };
};
