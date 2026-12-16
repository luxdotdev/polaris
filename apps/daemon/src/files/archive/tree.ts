import { constants } from "node:fs";
import { lstat, open, opendir, readlink, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { FsFailure } from "../fs.ts";
import type { ZipEntry } from "./zip.ts";

// Keep the metadata for progress and the central directory bounded independently of file sizes.
const MAX_ENTRIES = 100_000;

const MAX_NAMES = 8 * 1024 * 1024;

export interface Entry extends ZipEntry {
  readonly dev: number;
  readonly ino: number;
}

const safeComponent = (name: string) =>
  name !== "" && name !== "." && name !== ".." && !/[\\/:\0\uFFFD]/u.test(name);

const changed = (path: string) => new FsFailure(path, "ESTALE", `Archive source changed: ${path}`);

export const scanFolder = async (path: string, signal: AbortSignal) => {
  const source = await lstat(path);

  if (!source.isDirectory()) throw new FsFailure(path, "ENOTDIR", `not a directory: ${path}`);
  const root = await realpath(path);
  const entries: Entry[] = [];
  let nameBytes = 0;

  const scan = async (prefix: string, expected: Pick<Entry, "dev" | "ino">) => {
    const directory = resolve(root, prefix);
    signal.throwIfAborted();

    const current = await lstat(directory);

    if (
      !current.isDirectory() ||
      current.dev !== expected.dev ||
      current.ino !== expected.ino ||
      (await realpath(directory)) !== directory
    )
      throw changed(directory);

    for await (const child of await opendir(directory)) {
      signal.throwIfAborted();

      if (child.isSymbolicLink()) continue;

      if (!safeComponent(child.name))
        throw new FsFailure(directory, "EINVAL", "Unsafe ZIP entry name");
      const relative = prefix + child.name;
      const stat = await lstat(join(root, relative));

      if (!stat.isFile() && !stat.isDirectory()) continue;
      const name = stat.isDirectory() ? `${relative}/` : relative;
      const length = Buffer.byteLength(name);
      nameBytes += length;

      if (entries.length >= MAX_ENTRIES || length > 65535 || nameBytes > MAX_NAMES) {
        throw new FsFailure(path, "EFBIG", "Too many or too long paths for a folder archive");
      }

      entries.push({
        name,
        size: stat.isFile() ? stat.size : 0,
        mode: stat.mode,
        modified: stat.mtimeMs,
        dev: stat.dev,
        ino: stat.ino,
        offset: 0,
        crc: 0,
      });
    }
  };

  await scan("", source);

  // Breadth first: one directory open even in a deeply nested tree.
  for (const entry of entries) if (entry.name.endsWith("/")) await scan(entry.name, entry);

  return { root, entries };
};

// Check the open descriptor, not just the pathname: an ancestor can be replaced after the walk.
const descriptorPath = (fd: number, path: string) => {
  if (process.platform === "linux") return readlink(`/proc/self/fd/${fd}`);

  if (process.platform === "darwin") return realpath(`/dev/fd/${fd}`);

  return realpath(path);
};

export const openEntry = async (root: string, entry: Entry) => {
  const path = join(root, entry.name);
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);

  try {
    const stat = await handle.stat();

    if (
      !stat.isFile() ||
      stat.dev !== entry.dev ||
      stat.ino !== entry.ino ||
      stat.size !== entry.size ||
      (await descriptorPath(handle.fd, path)) !== path
    )
      throw changed(path);

    return handle;
  } catch (cause) {
    await handle.close();
    throw cause;
  }
};
