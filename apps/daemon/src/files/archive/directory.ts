import { CString, dlopen, read, toArrayBuffer } from "bun:ffi";
import { join, toNamespacedPath } from "node:path";
import { getSystemErrorName } from "node:util";
import { hostPlatform, libcPath } from "../../platform/index.ts";
import { FsFailure } from "../fs.ts";

// Bun 1.4.4's fs.Dir caches readdir's entire array on first read, regardless of bufferSize.
// Use one native cursor, closed by IteratorClose even when the consumer aborts or hits a limit.
export const directoryEntries = (path: string) =>
  hostPlatform().os === "win32" ? windowsEntries(path) : posixEntries(path);

const loadPosix = () => {
  const { os, arch } = hostPlatform();

  if (!(os === "darwin" && arch === "arm64") && os !== "linux") {
    throw new Error(`Unsupported directory layout: ${os}-${arch}`);
  }

  const common = {
    opendir: { args: ["ptr"], returns: "ptr" },
    readdir: { args: ["ptr"], returns: "ptr" },
    closedir: { args: ["ptr"], returns: "i32" },
  } as const;

  const errno = { args: [], returns: "ptr" } as const;

  const { symbols } =
    os === "darwin"
      ? dlopen(libcPath(), { ...common, __error: errno })
      : dlopen(libcPath(), { ...common, __errno_location: errno });

  const address = "__error" in symbols ? symbols.__error() : symbols.__errno_location();

  if (!address) throw new Error("Cannot read errno");

  // struct dirent: d_type immediately precedes d_name on Darwin arm64 and 64-bit Linux.
  return {
    symbols,
    errno: new Int32Array(toArrayBuffer(address, 0, 4)),
    nameOffset: os === "darwin" ? 21 : 19,
  };
};

let posix: ReturnType<typeof loadPosix> | undefined;

const posixError = (path: string, errno: number) => {
  const code = errno > 0 ? getSystemErrorName(-errno) : "EIO";

  return new FsFailure(path, code, `${code}: cannot list directory '${path}'`);
};

function* posixEntries(path: string) {
  const { symbols, errno, nameOffset } = (posix ??= loadPosix());
  const dir = symbols.opendir(Buffer.from(`${path}\0`));

  if (!dir) throw posixError(path, errno[0]!);

  try {
    for (;;) {
      // readdir returns NULL at both EOF (errno unchanged) and error.
      errno[0] = 0;
      const entry = symbols.readdir(dir);

      if (!entry) {
        if (errno[0] !== 0) throw posixError(path, errno[0]);

        return;
      }

      const name = new CString(entry, nameOffset).toString();

      if (name !== "." && name !== "..") {
        yield { name, link: read.u8(entry, nameOffset - 1) === 10 /* DT_LNK */ };
      }
    }
  } finally {
    symbols.closedir(dir);
  }
}

const loadWindows = () =>
  dlopen("kernel32.dll", {
    FindFirstFileW: { args: ["ptr", "ptr"], returns: "u64" },
    FindNextFileW: { args: ["u64", "ptr"], returns: "i32" },
    FindClose: { args: ["u64"], returns: "i32" },
    GetLastError: { args: [], returns: "u32" },
  }).symbols;

let windows: ReturnType<typeof loadWindows> | undefined;

const windowsError = (path: string, error: number) => {
  const code =
    new Map([
      [3, "ENOENT"],
      [5, "EACCES"],
      [267, "ENOTDIR"],
    ]).get(error) ?? "EIO";

  return new FsFailure(path, code, `Win32 error ${error}: cannot list directory '${path}'`);
};

function* windowsEntries(path: string) {
  const api = (windows ??= loadWindows());
  const pattern = Buffer.from(`${toNamespacedPath(join(path, "*"))}\0`, "utf16le");
  // WIN32_FIND_DATAW: cFileName (260 WCHARs) begins at byte 44.
  const data = Buffer.alloc(592);
  const handle = api.FindFirstFileW(pattern, data);

  if (handle === 0xffff_ffff_ffff_ffffn) {
    const error = api.GetLastError();

    if (error === 2) return; // ERROR_FILE_NOT_FOUND: no matches.
    throw windowsError(path, error);
  }

  try {
    do {
      const name = data.toString("utf16le", 44, 564).split("\0", 1)[0]!;

      if (name !== "." && name !== "..") {
        // IO_REPARSE_TAG_SYMLINK or a junction. lstat also checks the current path before use.
        const tag = data.readUInt32LE(36);
        yield {
          name,
          link: (data.readUInt32LE(0) & 0x400) !== 0 && (tag === 0xa000000c || tag === 0xa0000003),
        };
      }
    } while (api.FindNextFileW(handle, data));

    const error = api.GetLastError();

    if (error !== 18) throw windowsError(path, error); // ERROR_NO_MORE_FILES
  } finally {
    api.FindClose(handle);
  }
}
