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

/**
 * The worker cap at this load: the full cap up to one runnable process per core, then shrunk
 * in proportion (load twice the cores halves it), never below one so work still moves.
 */
export const capUnderLoad = (cap: number, load: number, cores: number): number => {
  if (cores <= 0 || load <= cores) return cap;

  return Math.max(1, Math.min(cap, Math.floor((cap * cores) / load)));
};
