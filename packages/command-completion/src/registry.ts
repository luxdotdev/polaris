import { Predicate } from "effect";
import type { FigSpec, FigSubcommand, FigVersionedSpecDescriptor } from "./figTypes.ts";
import { SPEC_LOADERS, type SpecLoader } from "./specLoaders.ts";
import type { SpecRegistry } from "./types.ts";

const isVersionedDescriptor = (
  value: FigSubcommand | FigVersionedSpecDescriptor
): value is FigVersionedSpecDescriptor => "versionedSpecPath" in value;

/** Resolve a `FigSpec` (plain subcommand or factory function) to a `FigSubcommand`. */
export const materializeSpec = (spec: FigSpec): FigSubcommand | null => {
  if (!Predicate.isFunction(spec)) return spec;

  const produced = spec();

  if (isVersionedDescriptor(produced)) return null;

  return produced;
};

/**
 * Create a lazy per-command spec registry backed by dynamic ES module loaders.
 * Each command's spec module is loaded at most once and cached in memory for
 * zero-latency synchronous lookups.
 */
export const createSpecRegistry = (
  loaders: Readonly<Record<string, SpecLoader>> = SPEC_LOADERS
): SpecRegistry => {
  const cache = new Map<string, FigSubcommand | null>();
  const inflight = new Map<string, Promise<FigSubcommand | null>>();
  const customLoaders = new Map<string, SpecLoader>(Object.entries(loaders));

  const has = (command: string): boolean => cache.has(command) || customLoaders.has(command);

  const list = (): ReadonlyArray<string> =>
    [...new Set([...customLoaders.keys(), ...cache.keys()])].sort((a, b) => a.localeCompare(b));

  const getCached = (command: string): FigSubcommand | null => cache.get(command) ?? null;

  const register = (command: string, spec: FigSpec): void => {
    cache.set(command, materializeSpec(spec));
  };

  const load = async (command: string): Promise<FigSubcommand | null> => {
    if (cache.has(command)) return cache.get(command) ?? null;

    const pending = inflight.get(command);

    if (pending !== undefined) return pending;

    const loader = customLoaders.get(command);

    if (loader === undefined) {
      cache.set(command, null);

      return null;
    }

    const promise = loader()
      .then((mod) => {
        const materialized = materializeSpec(mod.default);
        cache.set(command, materialized);

        return materialized;
      })
      .catch(() => {
        cache.set(command, null);

        return null;
      })
      .finally(() => {
        inflight.delete(command);
      });

    inflight.set(command, promise);

    return promise;
  };

  return { has, list, getCached, load, register };
};

/** Shared default registry wired to the vendored `withfig/autocomplete` specs. */
export const defaultRegistry: SpecRegistry = createSpecRegistry(SPEC_LOADERS);

export const preloadSpec = (command: string): Promise<FigSubcommand | null> =>
  defaultRegistry.load(command);

export const getCachedSpec = (command: string): FigSubcommand | null =>
  defaultRegistry.getCached(command);

export const hasSpec = (command: string): boolean => defaultRegistry.has(command);

export const listCommands = (): ReadonlyArray<string> => defaultRegistry.list();
