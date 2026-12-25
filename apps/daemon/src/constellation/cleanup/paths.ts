import { promises, realpathSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { Predicate } from "effect";

/** Names that may be one file on some filesystem, by case or Unicode form, fold to one string. */
const fold = (name: string) => name.normalize("NFD").toUpperCase().toLowerCase().normalize("NFD");

/** Windows opens a file by an 8.3 name, or with dots and spaces after it, that no listing shows. */
const UNLISTED_NAME = /~|[. ]$/;

/** The names in `dir`, none when it isn't there, or null when it can't be read. */
const namesIn = async (dir: string): Promise<ReadonlySet<string> | null> => {
  try {
    return new Set((await promises.readdir(dir)).map(fold));
  } catch (cause) {
    const absent =
      Predicate.hasProperty(cause, "code") && (cause.code === "ENOENT" || cause.code === "ENOTDIR");

    return absent ? new Set() : null;
  }
};

const realOrNull = async (path: string) => {
  try {
    return await promises.realpath(path);
  } catch {
    return null;
  }
};

/**
 * Resolves paths for one cleanup run (V-7). `real` looks each path up once, and a missing one stays
 * so until `lookAgain`, which the last read before a removal runs: a session may have made it.
 */
export const pathResolver = () => {
  const existing = new Map<string, string>();
  const missing = new Map<string, string>();
  /** The missing paths by the directory that would list them. */
  const missingIn = new Map<string, Set<string>>();
  let appeared = 0;

  const real = (path: string) => {
    const cached = existing.get(path) ?? missing.get(path);

    if (cached !== undefined) return cached;

    try {
      const found = realpathSync.native(path);
      existing.set(path, found);

      return found;
    } catch {
      const absolute = resolve(path);
      const dir = dirname(absolute);
      const beside = missingIn.get(dir) ?? new Set();
      missingIn.set(dir, beside.add(path));
      missing.set(path, absolute);

      return absolute;
    }
  };

  const lookIn = async (dir: string, paths: Set<string>) => {
    const names = await namesIn(dir);

    const listed = [...paths].filter((path) => {
      const name = basename(resolve(path));

      return (
        names === null || (names.size > 0 && (UNLISTED_NAME.test(name) || names.has(fold(name))))
      );
    });

    for (const path of listed) {
      const found = await realOrNull(path);

      if (found === null) continue;
      paths.delete(path);
      missing.delete(path);
      existing.set(path, found);
      appeared++;
    }

    if (paths.size === 0) missingIn.delete(dir);
  };

  return {
    real,
    /** Lists each directory missing paths would be in, once, and looks up only those now there. */
    lookAgain: async () => {
      await Promise.all([...missingIn].map(([dir, paths]) => lookIn(dir, paths)));
    },
    /** How many missing paths have appeared: what `real` answers changes only with it. */
    appeared: () => appeared,
  };
};
