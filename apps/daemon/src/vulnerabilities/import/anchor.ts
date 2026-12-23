/**
 * The roots an agent imports beneath, each held open (ENG-1108): a root is walked descriptor by
 * descriptor, and its files are opened from the directory that walk ended in, never by its path.
 */
import { closeSync, constants, openSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { linkAt, openAt } from "../../platform/openat.ts";

/** Symlinks followed while anchoring a root, as the system's own (macOS's `/var`). */
const MAX_HOPS = 32;

/** Directories walked beneath a root. */
const MAX_DEPTH = 128;

/** A root as given and as reached, and the directory reached, open until `close`. */
export interface Anchor {
  readonly given: string;
  readonly real: string;
  readonly fd: number;
  readonly close: () => void;
}

const partsOf = (path: string) => path.split(sep).filter(Boolean);

const openTop = () => openSync(sep, constants.O_RDONLY | constants.O_DIRECTORY);

/**
 * `root` opened component by component, following only symlinks the superuser owns (the
 * system's); null when a symlink of anyone else's leads there, so no one can redirect it.
 */
export const anchorOf = (root: string): Anchor | null => {
  const given = resolve(root);
  const pending = partsOf(given);
  let real: string = sep;
  let hops = 0;
  let held = openTop();
  let reached = false;

  const moveTo = (fd: number) => {
    closeSync(held);
    held = fd;
  };

  try {
    for (let part = pending.shift(); part !== undefined; part = pending.shift()) {
      const child = openAt(held, part, true);

      if (child !== null) {
        moveTo(child);
        real = join(real, part);
        continue;
      }

      const link = linkAt(held, part);
      hops += 1;

      if (link === null || link.uid !== 0 || hops > MAX_HOPS) return null;
      pending.unshift(...partsOf(resolve(real, link.target)));
      moveTo(openTop());
      real = sep;
    }

    reached = true;
    const fd = held;

    return { given, real, fd, close: () => closeSync(fd) };
  } finally {
    if (!reached) closeSync(held);
  }
};

/** The file at `path` beneath `anchor`, no symlink followed; null when it can't be opened so. */
export const openBeneath = (anchor: Anchor, path: string) => {
  const parts = partsOf(path);

  if (parts.length === 0 || parts.length > MAX_DEPTH || parts.includes("..")) return null;
  let held = anchor.fd;

  for (const [index, part] of parts.entries()) {
    const child = openAt(held, part, index < parts.length - 1);

    if (held !== anchor.fd) closeSync(held);

    if (child === null) return null;
    held = child;
  }

  return held;
};
