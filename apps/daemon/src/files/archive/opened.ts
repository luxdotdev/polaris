import { dlopen } from "bun:ffi";
import { constants } from "node:fs";
import { readlink } from "node:fs/promises";
import { toNamespacedPath } from "node:path";
import { type FileIdentity, sameFile } from "../sameFile.ts";

/** A file as a handle to it reports it: where it really is, and which file it is. */
export interface IdentifiedFile extends FileIdentity {
  readonly path: string;
}

export type Identify = (path: string) => IdentifiedFile;

const INVALID_HANDLE = 0xffff_ffff_ffff_ffffn;

const PATH_CHARS = 32_768;

const loadWindows = () =>
  dlopen("kernel32.dll", {
    CreateFileW: { args: ["ptr", "u32", "u32", "ptr", "u32", "u32", "u64"], returns: "u64" },
    GetFinalPathNameByHandleW: { args: ["u64", "ptr", "u32", "u32"], returns: "u32" },
    GetFileInformationByHandle: { args: ["u64", "ptr"], returns: "i32" },
    CloseHandle: { args: ["u64"], returns: "i32" },
  }).symbols;

let api: ReturnType<typeof loadWindows> | undefined;

const withoutNamespace = (path: string) =>
  path.startsWith("\\\\?\\UNC\\") ? `\\\\${path.slice(8)}` : path.replace(/^\\\\\?\\/, "");

/** Reads the path and the file ID from one handle, so no swap can come between them. */
const identifyWindows: Identify = (path) => {
  api ??= loadWindows();
  const name = Buffer.from(`${toNamespacedPath(path)}\0`, "utf16le");
  // FILE_READ_ATTRIBUTES, all sharing, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS.
  const handle = api.CreateFileW(name, 0x80, 7, null, 3, 0x0200_0000, 0n);

  if (handle === INVALID_HANDLE) throw new Error(`Cannot open ${path}`);

  try {
    const target = Buffer.alloc(PATH_CHARS * 2);
    const length = api.GetFinalPathNameByHandleW(handle, target, PATH_CHARS, 0);
    // BY_HANDLE_FILE_INFORMATION: the volume serial at 28, the file index's halves at 44 and 48.
    const info = Buffer.alloc(52);

    if (length === 0 || length >= PATH_CHARS || !api.GetFileInformationByHandle(handle, info))
      throw new Error(`Cannot identify ${path}`);
    const index = (BigInt(info.readUInt32LE(44)) << 32n) | BigInt(info.readUInt32LE(48));

    return {
      path: withoutNamespace(target.toString("utf16le", 0, length * 2)),
      dev: BigInt(info.readUInt32LE(28)),
      ino: index,
    };
  } finally {
    api.CloseHandle(handle);
  }
};

export interface OpenPlatform {
  readonly os: string;
  readonly identify: Identify;
}

export const hostPlatform: OpenPlatform = { os: process.platform, identify: identifyWindows };

// Darwin's O_NOFOLLOW_ANY (sys/fcntl.h) checks every component atomically. /dev/fd can
// name an arbitrary sibling of a hard link, so it cannot prove which path we opened.
export const noFollowFlag = (os: string) =>
  os === "darwin" ? 0x2000_0000 : (constants.O_NOFOLLOW ?? 0);

/** A stat may give an id past 2^63 as a negative number, and Windows itself never does. */
const unsigned = ({ dev, ino }: FileIdentity): FileIdentity => ({
  dev,
  ino: BigInt.asUintN(64, ino),
});

/**
 * Whether the open file is the one at `path` with no link on the way: an ancestor can be replaced
 * after the walk. Never answered from the pathname alone, which may have changed back since the
 * open (V-440); false when nothing can prove it.
 */
export const isOpenedAt = async (
  { os, identify }: OpenPlatform,
  path: string,
  fd: number,
  opened: FileIdentity
): Promise<boolean> => {
  if (os === "darwin") return true; // O_NOFOLLOW_ANY refused any link.

  if (os === "linux") return (await readlink(`/proc/self/fd/${fd}`)) === path;

  if (os !== "win32") return false;

  try {
    // Bun hides the descriptor's HANDLE, so a second one must name the path and be the same file.
    const found = identify(path);

    return found.path === path && sameFile(unsigned(found), unsigned(opened));
  } catch {
    return false;
  }
};
