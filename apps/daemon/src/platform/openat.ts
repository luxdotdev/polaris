/**
 * Files reached from a held directory (`openat`), so nothing a pathname check saw can be swapped
 * before the open. macOS and Linux only; loaded on first use, since it binds libc.
 */
import { dlopen, FFIType } from "bun:ffi";
import { closeSync, constants, fstatSync } from "node:fs";
import { hostPlatform, libcPath } from "./index.ts";

const DARWIN = process.platform === "darwin";

const CLOSE_ON_EXEC = DARWIN ? 0x01000000 : 0x80000;

/** Opens a symlink itself, never waiting on a FIFO: `O_SYMLINK` on macOS, `O_PATH` on Linux. */
const THE_LINK = 0x200000 | (DARWIN ? constants.O_NONBLOCK : constants.O_NOFOLLOW);

/** Longer than any target either system stores (`PATH_MAX`). */
const TARGET_BYTES = 4097;

// openat has three fixed arguments; its variadic mode is unused without O_CREAT.
const loadOpenat = () =>
  dlopen(libcPath(), {
    openat: { args: [FFIType.i32, FFIType.ptr, FFIType.i32], returns: FFIType.i32 },
  });

const loadDarwinReadlink = () =>
  dlopen(libcPath(), {
    freadlink: { args: [FFIType.i32, FFIType.ptr, FFIType.u64], returns: FFIType.i64 },
  });

const loadLinuxReadlink = () =>
  dlopen(libcPath(), {
    readlinkat: {
      args: [FFIType.i32, FFIType.ptr, FFIType.ptr, FFIType.u64],
      returns: FFIType.i64,
    },
  });

let openat: ReturnType<typeof loadOpenat> | undefined;

let darwinReadlink: ReturnType<typeof loadDarwinReadlink> | undefined;

let linuxReadlink: ReturnType<typeof loadLinuxReadlink> | undefined;

/** Whether this Host has the calls this module binds. */
export const hasOpenat = () => ["darwin", "linux"].includes(hostPlatform().os);

const openWith = (directory: number, name: string, flags: number) => {
  // libc would stop at a NUL, opening another name than the caller checked.
  if (name.includes("\0")) return null;
  openat ??= loadOpenat();
  const fd = openat.symbols.openat(directory, Buffer.from(`${name}\0`), flags | CLOSE_ON_EXEC);

  return fd < 0 ? null : fd;
};

/** `name` in the held `directory`, opened to read; null when it can't be, or is a symlink. */
export const openAt = (directory: number, name: string, isDirectory: boolean) =>
  openWith(
    directory,
    name,
    constants.O_RDONLY |
      constants.O_NOFOLLOW |
      constants.O_NONBLOCK |
      (isDirectory ? constants.O_DIRECTORY : 0)
  );

const readHeldLink = (fd: number, target: Buffer) => {
  if (DARWIN) {
    darwinReadlink ??= loadDarwinReadlink();

    return Number(darwinReadlink.symbols.freadlink(fd, target, target.length));
  }

  linuxReadlink ??= loadLinuxReadlink();

  return Number(linuxReadlink.symbols.readlinkat(fd, Buffer.from("\0"), target, target.length));
};

/** The symlink `name` in the held `directory`: its owner and target, both read from one descriptor. */
export const linkAt = (directory: number, name: string) => {
  const fd = openWith(directory, name, THE_LINK);

  if (fd === null) return null;

  try {
    const entry = fstatSync(fd);

    if (!entry.isSymbolicLink()) return null;
    const target = Buffer.alloc(TARGET_BYTES);
    const length = readHeldLink(fd, target);

    if (length <= 0 || length === target.length) return null;

    return { uid: entry.uid, target: target.toString("utf8", 0, length) };
  } finally {
    closeSync(fd);
  }
};
