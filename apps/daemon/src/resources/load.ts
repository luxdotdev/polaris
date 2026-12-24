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

/** The load average under which a cap shrunk on `cores` is restored, to one decimal. */
export const restoreBelow = (cores: number) => Math.round(cores * LOAD_RESTORE * 10) / 10;

/** Hosts with this many cores keep a floor under the backoff; smaller ones (a Pi 4) go down to one. */
export const FLOOR_CORES = 8;

/** The fewest worker slots load leaves: a quarter of the cores from `FLOOR_CORES` up, else one. */
export const loadFloor = (cores: number) => (cores >= FLOOR_CORES ? Math.floor(cores / 4) : 1);

export interface LoadCap {
  readonly cap: number;
  readonly shrunk: boolean;
}

/**
 * The worker cap at this load. It shrinks once load passes the cores, in proportion (twice the
 * cores halves it) and by at least one slot, never below `loadFloor` nor above the configured cap;
 * it is restored below `LOAD_RESTORE`. A cap already at the floor never shrinks.
 */
export const capUnderLoad = (
  cap: number,
  load: number,
  cores: number,
  shrunk: boolean
): LoadCap => {
  const floor = Math.min(cap, loadFloor(cores));
  const under = cores > 0 && (shrunk ? load >= cores * LOAD_RESTORE : load > cores);

  if (!under || cap <= floor) return { cap, shrunk: false };

  return {
    cap: Math.max(floor, Math.min(cap - 1, Math.floor((cap * cores) / load))),
    shrunk: true,
  };
};
