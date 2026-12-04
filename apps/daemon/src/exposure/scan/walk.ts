/** The checkout's files, relative and POSIX, without dependencies, build output or VCS data. */
import { opendir } from "node:fs/promises";
import { join, posix } from "node:path";
import { read } from "../../data/read.ts";

/** Folders never scanned: installed packages, build output, caches and VCS data. */
const SKIPPED = new Set([
  "node_modules",
  ".git",
  ".hg",
  ".svn",
  "dist",
  "build",
  "out",
  ".next",
  ".turbo",
  ".vercel",
  ".output",
  ".nuxt",
  ".svelte-kit",
  ".cache",
  "coverage",
  "vendor",
  "target",
  ".expo",
  "Pods",
]);

/** The most files one scan lists; a larger checkout is scanned in part, and says so. */
export const MAX_SCANNED_FILES = 30_000;

/** Files larger than this are skipped: generated bundles, not code anyone wrote routes in. */
export const MAX_SOURCE_BYTES = 512 * 1024;

/**
 * The most directory entries one scan visits, files and folders alike. It bounds the work and
 * the queue of folders still to list, however many empty folders a checkout holds.
 */
export const MAX_SCANNED_ENTRIES = 100_000;

export interface ListLimits {
  readonly files: number;
  readonly entries: number;
}

export interface Listing {
  readonly files: ReadonlyArray<string>;
  /** A limit ran out, so files past it weren't listed. */
  readonly truncated: boolean;
}

interface Walk {
  readonly root: string;
  readonly files: Array<string>;
  readonly limits: ListLimits;
  entries: number;
}

/** One folder's subfolders worth scanning, its files appended to the walk; false once out of entries. */
const listDirectory = async (walk: Walk, dir: string, dirs: Array<string>) => {
  const handle = await opendir(join(walk.root, dir)).catch(() => undefined);

  if (handle === undefined) return true;
  const files: Array<string> = [];
  const found: Array<string> = [];

  for await (const entry of handle) {
    walk.entries += 1;

    if (walk.entries > walk.limits.entries) return false;
    const path = dir === "" ? entry.name : posix.join(dir, entry.name);

    if (entry.isDirectory() && !SKIPPED.has(entry.name)) found.push(path);
    else if (entry.isFile()) files.push(path);
  }

  walk.files.push(...files.sort());
  dirs.push(...found.sort());

  return true;
};

/** Breadth-first, so a cut-off scan keeps the shallow files where Services are declared. */
export const listFiles = async (
  root: string,
  limits: ListLimits = { files: MAX_SCANNED_FILES, entries: MAX_SCANNED_ENTRIES },
  signal?: AbortSignal
): Promise<Listing> => {
  const walk: Walk = { root, files: [], limits, entries: 0 };
  let queue = [""];

  while (queue.length > 0) {
    const next: Array<string> = [];

    for (const dir of queue) {
      signal?.throwIfAborted();

      if (!(await listDirectory(walk, dir, next)) || walk.files.length >= limits.files)
        return { files: walk.files.slice(0, limits.files), truncated: true };
    }

    queue = next;
  }

  return { files: walk.files, truncated: false };
};

/**
 * A file's text, or undefined when it's missing, empty, too large to be hand-written code, or
 * not a regular file inside the checkout (a symlink swapped in after listing is never followed).
 */
export const readText = async (root: string, path: string) => {
  const text = await read(root, path, MAX_SOURCE_BYTES);

  return text === "" ? undefined : text;
};

/** Bytes one scan may still hold of a kind of file; once a file doesn't fit, nothing more is read. */
export interface ByteBudget {
  left: number;
  exhausted: boolean;
}

export const byteBudget = (bytes: number): ByteBudget => ({ left: bytes, exhausted: false });

/** `readText`, counted against `budget`: undefined once a file doesn't fit what's left. */
export const readCounted = async (root: string, path: string, budget: ByteBudget) => {
  if (budget.exhausted) return undefined;
  const text = await readText(root, path);
  const bytes = text === undefined ? 0 : Buffer.byteLength(text);

  if (bytes > budget.left) {
    budget.exhausted = true;

    return undefined;
  }

  budget.left -= bytes;

  return text;
};
