/** The checkout's files, relative and POSIX, without dependencies, build output or VCS data. */
import { readdir, readFile, stat } from "node:fs/promises";
import { join, posix } from "node:path";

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

export interface Listing {
  readonly files: ReadonlyArray<string>;
  readonly truncated: boolean;
}

/** Breadth-first, so a cut-off scan keeps the shallow files where Services are declared. */
export const listFiles = async (root: string, limit = MAX_SCANNED_FILES): Promise<Listing> => {
  const files: Array<string> = [];
  let queue = [""];

  while (queue.length > 0) {
    const next: Array<string> = [];

    for (const dir of queue) {
      const listed = await listDirectory(root, dir);
      next.push(...listed.dirs);
      files.push(...listed.files);

      if (files.length >= limit) return { files: files.slice(0, limit), truncated: true };
    }

    queue = next;
  }

  return { files, truncated: false };
};

/** One folder's files and the subfolders worth scanning, sorted by name. */
const listDirectory = async (root: string, dir: string) => {
  const entries = await readdir(join(root, dir), { withFileTypes: true }).catch(() => []);
  const dirs: Array<string> = [];
  const files: Array<string> = [];

  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const path = dir === "" ? entry.name : posix.join(dir, entry.name);

    if (entry.isDirectory() && !SKIPPED.has(entry.name)) dirs.push(path);
    else if (entry.isFile()) files.push(path);
  }

  return { dirs, files };
};

/** A file's text, or undefined when it's missing or too large to be hand-written code. */
export const readText = async (root: string, path: string) => {
  const full = join(root, path);

  const size = await stat(full).then(
    (info) => info.size,
    () => undefined
  );

  if (size === undefined || size > MAX_SOURCE_BYTES) return undefined;

  return readFile(full, "utf8").catch(() => undefined);
};
