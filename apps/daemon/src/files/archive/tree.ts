import { constants } from "node:fs";
import { type FileHandle, lstat, open, readlink, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { setImmediate } from "node:timers/promises";
import { FsFailure } from "../fs.ts";
import { directoryEntries } from "./directory.ts";
import type { ZipEntry } from "./zip.ts";

// Keep the metadata for progress and the central directory bounded independently of file sizes.
const MAX_ENTRIES = 100_000;

const MAX_NAMES = 8 * 1024 * 1024;

export interface Entry extends ZipEntry {
  readonly dev: number;
  readonly ino: number;
  readonly ctimeMs: number;
}

const safeComponent = (name: string) =>
  name !== "" && name !== "." && name !== ".." && !/[\\/:\0\uFFFD]/u.test(name);

const changed = (path: string) => new FsFailure(path, "ESTALE", `Archive source changed: ${path}`);

const checkDirectory = async (directory: string, expected: Pick<Entry, "dev" | "ino">) => {
  const current = await lstat(directory);

  if (
    !current.isDirectory() ||
    current.dev !== expected.dev ||
    current.ino !== expected.ino ||
    (await realpath(directory)) !== directory
  )
    throw changed(directory);
};

export const scanFolder = async (
  path: string,
  signal: AbortSignal,
  readDirectory = directoryEntries
) => {
  const source = await lstat(path);

  if (!source.isDirectory()) throw new FsFailure(path, "ENOTDIR", `not a directory: ${path}`);
  const root = await realpath(path);
  const entries: Entry[] = [];
  let visited = 0;
  let nameBytes = 0;

  const charge = (name: string) => {
    const length = Buffer.byteLength(name);
    nameBytes += length;

    if (visited > MAX_ENTRIES || length > 65535 || nameBytes > MAX_NAMES) {
      throw new FsFailure(path, "EFBIG", "Too many or too long paths for a folder archive");
    }
  };

  const scan = async (prefix: string, expected: Pick<Entry, "dev" | "ino">) => {
    const directory = resolve(root, prefix);
    signal.throwIfAborted();

    await checkDirectory(directory, expected);
    signal.throwIfAborted();

    for await (const child of readDirectory(directory)) {
      // Links can skip every asynchronous stat. Give the RPC a turn to cancel anyway.
      visited++;

      if (visited % 128 === 0) await setImmediate();
      signal.throwIfAborted();

      const relative = prefix + child.name;

      if (child.link) {
        charge(relative);
        continue;
      }

      const stat = await lstat(join(root, relative));

      const name = stat.isDirectory() ? `${relative}/` : relative;
      charge(name);

      if (!stat.isFile() && !stat.isDirectory()) continue;

      if (!safeComponent(child.name))
        throw new FsFailure(directory, "EINVAL", "Unsafe ZIP entry name");

      entries.push({
        name,
        size: stat.isFile() ? stat.size : 0,
        mode: stat.mode,
        modified: stat.mtimeMs,
        ctimeMs: stat.ctimeMs,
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

  signal.throwIfAborted();

  return { root, entries };
};

// Check the open descriptor, not just the pathname: an ancestor can be replaced after the walk.
const descriptorPath = (fd: number, path: string) => {
  if (process.platform === "linux") return readlink(`/proc/self/fd/${fd}`);

  if (process.platform === "darwin") return realpath(`/dev/fd/${fd}`);

  return realpath(path);
};

export const checkEntry = async (root: string, entry: Entry, handle: FileHandle) => {
  const stat = await handle.stat();

  if (
    !stat.isFile() ||
    stat.dev !== entry.dev ||
    stat.ino !== entry.ino ||
    stat.size !== entry.size ||
    stat.mtimeMs !== entry.modified ||
    stat.ctimeMs !== entry.ctimeMs
  )
    throw changed(join(root, entry.name));
};

export const openEntry = async (root: string, entry: Entry) => {
  const path = join(root, entry.name);
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);

  try {
    await checkEntry(root, entry, handle);

    if ((await descriptorPath(handle.fd, path)) !== path) throw changed(path);

    return handle;
  } catch (cause) {
    await handle.close();
    throw cause;
  }
};
