/**
 * Where a profiled function's code lives, which colours its flame frames (DESIGN.md, Traces →
 * Profile): the checkout's own code, a dependency, the runtime, or the Daemon's `(idle)` frame.
 */
import type { ProfileFunction } from "@polaris/protocol";
import { ESCAPES_CHECKOUT, functionPath, RUNTIME_FILE } from "./labels.ts";

export type Origin = "own" | "dependency" | "runtime" | "idle";

const ABSOLUTE = /^(?:\/|[A-Za-z]:[\\/]|\\\\)/;

const DEPENDENCY = /(?:^|[\\/])node_modules[\\/]/;

/** The Daemon names idle gaps as V8 names its own idle samples (ADR 0143). */
const IDLE = "(idle)";

/**
 * A file the Daemon made checkout-relative is the checkout's own code; a path outside the
 * checkout that isn't the runtime's is a dependency's (a global cache, a linked package).
 */
export const originOf = (fn: ProfileFunction, checkout: string | null): Origin => {
  const path = functionPath(fn, checkout);

  if (path === null) return fn.name === IDLE ? "idle" : "runtime";

  if (RUNTIME_FILE.test(path)) return "runtime";

  if (DEPENDENCY.test(path) || ABSOLUTE.test(path) || ESCAPES_CHECKOUT.test(path))
    return "dependency";

  return "own";
};

const cache = new WeakMap<ReadonlyArray<ProfileFunction>, Map<string | null, Origin[]>>();

/** Every hot function's origin, by index; computed once per Profile and checkout. */
export const originsOf = (
  functions: ReadonlyArray<ProfileFunction>,
  checkout: string | null
): ReadonlyArray<Origin> => {
  let byCheckout = cache.get(functions);

  if (byCheckout === undefined) {
    byCheckout = new Map();
    cache.set(functions, byCheckout);
  }

  let origins = byCheckout.get(checkout);

  if (origins === undefined) {
    origins = functions.map((fn) => originOf(fn, checkout));
    byCheckout.set(checkout, origins);
  }

  return origins;
};
