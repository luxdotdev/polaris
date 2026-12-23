/** Which cited files a change cannot affect through what they import (ADR 0129, V-76). */
import { posix } from "node:path";
import { Effect } from "effect";
import type { loadAstGrep } from "../rules/patterns/native.ts";
import { referencedModules, sourcePath } from "./labelReach.ts";
import { type Modes, regularMode } from "./labelSnapshot.ts";

/** Files that load no code. Any other file outside JS/TS has dependencies the scan can't read. */
const INERT: ReadonlySet<string> = new Set([".json", ".md", ".txt"]);

/** Named like data, but they run commands or name the scripts that do. */
const COMMANDS: ReadonlySet<string> = new Set(["CMakeLists.txt", "package.json"]);

const inert = (path: string) =>
  INERT.has(posix.extname(path)) && !COMMANDS.has(posix.basename(path));

type Lookup = {
  readonly api: Awaited<ReturnType<typeof loadAstGrep>>;
  /** Every path at the base, in the index, or changed by a pinned commit. */
  readonly modes: Modes;
  readonly changed: ReadonlySet<string>;
  readonly read: (path: string) => Effect.Effect<string | undefined>;
  readonly files: number;
  readonly chars: number;
};

/** The cited files that lead to no changed module. Unknown dependencies leave out only their file. */
export const independentFiles = Effect.fnUntraced(function* (
  cited: ReadonlyArray<string>,
  { api, modes, changed, read, files, chars }: Lookup
) {
  const known = new Map<string, ReadonlySet<string> | undefined>();
  let charsLeft = chars;

  const load = Effect.fnUntraced(function* (path: string) {
    if (!sourcePath(path) || !regularMode(modes.get(path)) || known.size >= files) return undefined;
    const text = yield* read(path);

    if (text === undefined || text.includes("\0") || text.length > charsLeft) return undefined;
    charsLeft -= text.length;

    return yield* Effect.try(() => referencedModules(api, path, text, modes)).pipe(
      Effect.orElseSucceed(() => undefined)
    );
  });

  const independent = Effect.fnUntraced(function* (root: string) {
    const pending = new Set([root]);

    for (const path of pending) {
      if (changed.has(path)) return false;

      if (inert(path)) continue;

      if (!known.has(path)) known.set(path, yield* load(path));
      const targets = known.get(path);

      if (targets === undefined) return false;

      for (const target of targets) pending.add(target);
    }

    return true;
  });

  return yield* Effect.filter(cited, independent);
});
