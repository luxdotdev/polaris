import { type BigIntStats, constants } from "node:fs";
import { type FileHandle, lstat, open, readlink, realpath } from "node:fs/promises";
import { join, resolve } from "node:path";
import { setImmediate } from "node:timers/promises";
import { FsFailure, toFsFailure } from "../fs.ts";
import { type FileIdentity, sameFile } from "../sameFile.ts";
import type { ReadDirectory } from "./directory.ts";
import { directorySession } from "./reader.ts";
import type { ZipEntry } from "./zip.ts";

// Keep the metadata for progress and the central directory bounded independently of file sizes.
const MAX_ENTRIES = 100_000;

const MAX_NAMES = 8 * 1024 * 1024;

export interface Entry extends ZipEntry, FileIdentity {
  readonly mtimeNs: bigint;
  readonly ctimeNs: bigint;
}

const safeComponent = (name: string) =>
  name !== "" && name !== "." && name !== ".." && !/[\\/:\0\uFFFD]/u.test(name);

const omitComponent = (name: string) =>
  /[\p{Cc}\p{Cf}<>"|?*]|[. ]$/u.test(name) ||
  /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[\d¹²³]) *(?:\.|$)/iu.test(name);

// Compare siblings only. A directory and a file share a key, before adding the ZIP slash.
const collisionKey = (name: string) => name.normalize().toLowerCase().toUpperCase().normalize();

const include = (
  siblings: Map<string, Entry>,
  directory: string,
  component: string,
  name: string,
  stat: BigIntStats
) => {
  if (!stat.isFile() && !stat.isDirectory()) return;

  if (!safeComponent(component)) throw new FsFailure(directory, "EINVAL", "Unsafe ZIP entry name");

  if (omitComponent(component)) return;
  const key = collisionKey(component);
  const previous = siblings.get(key);

  if (previous && previous.name <= name) return;
  siblings.set(key, {
    name,
    size: stat.isFile() ? Number(stat.size) : 0,
    mode: Number(stat.mode),
    modified: Number(stat.mtimeMs),
    mtimeNs: stat.mtimeNs,
    ctimeNs: stat.ctimeNs,
    dev: stat.dev,
    ino: stat.ino,
    offset: 0,
    crc: 0,
  });
};

const changed = (path: string) => new FsFailure(path, "ESTALE", `Archive source changed: ${path}`);

const checkDirectory = async (directory: string, expected: FileIdentity) => {
  const current = await lstat(directory, { bigint: true });

  if (
    !current.isDirectory() ||
    !sameFile(current, expected) ||
    (await realpath(directory)) !== directory
  )
    throw changed(directory);
};

export const scanFolder = async (path: string, signal: AbortSignal, reader?: ReadDirectory) => {
  const source = await lstat(path, { bigint: true });

  if (!source.isDirectory()) throw new FsFailure(path, "ENOTDIR", `not a directory: ${path}`);
  const root = await realpath(path);
  signal.throwIfAborted();
  const session = reader ? { read: reader, close: undefined } : directorySession(signal);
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

  const scan = async (prefix: string, expected: FileIdentity) => {
    const directory = resolve(root, prefix);
    const siblings = new Map<string, Entry>();
    signal.throwIfAborted();

    await checkDirectory(directory, expected);
    signal.throwIfAborted();

    for await (const child of session.read(directory)) {
      // Links can skip every asynchronous stat. Give the RPC a turn to cancel anyway.
      visited++;

      if (visited % 128 === 0) await setImmediate();
      signal.throwIfAborted();

      const relative = prefix + child.name;

      if (child.link) {
        charge(relative);
        continue;
      }

      const stat = await lstat(join(root, relative), { bigint: true });

      const name = stat.isDirectory() ? `${relative}/` : relative;
      charge(name);

      include(siblings, directory, child.name, name, stat);
    }

    for (const entry of siblings.values()) entries.push(entry);
  };

  try {
    await scan("", source);

    // Breadth first: one directory open even in a deeply nested tree.
    for (const entry of entries) if (entry.name.endsWith("/")) await scan(entry.name, entry);

    signal.throwIfAborted();

    return { root, entries };
  } finally {
    await session.close?.();
  }
};

// Check the open descriptor, not just the pathname: an ancestor can be replaced after the walk.
const descriptorPath = (fd: number, path: string) => {
  if (process.platform === "linux") return readlink(`/proc/self/fd/${fd}`);

  return realpath(path);
};

export const checkEntry = async (root: string, entry: Entry, handle: FileHandle) => {
  const stat = await handle.stat({ bigint: true });

  if (
    !stat.isFile() ||
    !sameFile(stat, entry) ||
    stat.size !== BigInt(entry.size) ||
    stat.mtimeNs !== entry.mtimeNs ||
    stat.ctimeNs !== entry.ctimeNs
  )
    throw changed(join(root, entry.name));
};

// Darwin's O_NOFOLLOW_ANY (sys/fcntl.h) checks every component atomically. /dev/fd can
// name an arbitrary sibling of a hard link, so it cannot prove which path we opened.
const noFollow = process.platform === "darwin" ? 0x2000_0000 : constants.O_NOFOLLOW;

export const openEntry = async (root: string, entry: Entry) => {
  const path = join(root, entry.name);

  const handle = await open(path, constants.O_RDONLY | noFollow | constants.O_NONBLOCK).catch(
    function openFailed(cause: unknown) {
      if (toFsFailure(path, cause).code === "ELOOP") throw changed(path);
      throw cause;
    }
  );

  try {
    await checkEntry(root, entry, handle);

    if (process.platform !== "darwin" && (await descriptorPath(handle.fd, path)) !== path)
      throw changed(path);

    return handle;
  } catch (cause) {
    await handle.close();
    throw cause;
  }
};
