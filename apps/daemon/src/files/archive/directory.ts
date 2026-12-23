import { CString, dlopen, read, toArrayBuffer } from "bun:ffi";
import { opendir } from "node:fs/promises";
import { join, toNamespacedPath } from "node:path";
import { getSystemErrorName } from "node:util";
import { libcPathOf, type PlatformFacts } from "../../platform/detect.ts";
import { callWithLastError } from "../../transport/windowsPipe/win32.ts";

export interface Child {
  readonly name: string;
  readonly link: boolean;
}

export type ReadDirectory = (path: string) => Iterable<Child> | AsyncIterable<Child>;

// Bun 1.4.4 caches readdir's entire array on first read. Only use this when native loading fails.
async function* portableEntries(path: string) {
  for await (const child of await opendir(path)) {
    yield { name: child.name, link: child.isSymbolicLink() };
  }
}

export const loadNative = (platform: PlatformFacts): ReadDirectory => {
  const { os, arch, libc } = platform;

  if (os === "win32" && arch === "x64") {
    const api = loadWindows();

    return (path) => windowsEntries(path, api);
  }

  if (arch !== "arm64" && arch !== "x64") return portableEntries;
  const linux = os === "linux" && (libc === "glibc" || libc === "musl");

  if (os !== "darwin" && !linux) return portableEntries;

  const api = loadPosix(os, arch, libcPathOf(platform));

  return (path) => posixEntries(path, api);
};

export const createDirectoryReader = (load: () => ReadDirectory): ReadDirectory => {
  let reader: ReadDirectory | undefined;

  return (path) => {
    if (!reader) {
      try {
        reader = load();
      } catch {
        reader = portableEntries;
      }
    }

    // Once a cursor opens, propagate I/O errors. Never restart a partially read directory.
    return reader(path);
  };
};

const loadPosix = (os: string, arch: string, library: string) => {
  const common = {
    opendir: { args: ["ptr"], returns: "ptr" },
    readdir: { args: ["ptr"], returns: "ptr" },
    closedir: { args: ["ptr"], returns: "i32" },
  } as const;

  const errno = { args: [], returns: "ptr" } as const;

  const loadDarwin = () => {
    if (arch === "arm64") return dlopen(library, { ...common, __error: errno }).symbols;

    // The Intel macOS SDK aliases these two calls to the 64-bit-inode ABI.
    const { symbols } = dlopen(library, {
      opendir$INODE64: common.opendir,
      readdir$INODE64: common.readdir,
      closedir: common.closedir,
      __error: errno,
    });

    return { ...symbols, opendir: symbols.opendir$INODE64, readdir: symbols.readdir$INODE64 };
  };

  const symbols =
    os === "darwin"
      ? loadDarwin()
      : dlopen(library, { ...common, __errno_location: errno }).symbols;

  const address = "__error" in symbols ? symbols.__error() : symbols.__errno_location();

  if (!address) throw new Error("Cannot read errno");

  // struct dirent: d_type immediately precedes d_name on 64-bit-inode Darwin and 64-bit Linux.
  return {
    symbols,
    errno: new Int32Array(toArrayBuffer(address, 0, 4)),
    nameOffset: os === "darwin" ? 21 : 19,
  };
};

const posixError = (path: string, errno: number) => {
  const code = errno > 0 ? getSystemErrorName(-errno) : "EIO";

  return Object.assign(new Error(`${code}: cannot list directory '${path}'`), { code });
};

function* posixEntries(path: string, { symbols, errno, nameOffset }: ReturnType<typeof loadPosix>) {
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

const windowsError = (path: string, error: number) => {
  const code =
    new Map([
      [3, "ENOENT"],
      [5, "EACCES"],
      [267, "ENOTDIR"],
    ]).get(error) ?? "EIO";

  return Object.assign(new Error(`Win32 error ${error}: cannot list directory '${path}'`), {
    code,
  });
};

const INVALID_HANDLE = 0xffff_ffff_ffff_ffffn;

function* windowsEntries(path: string, api: ReturnType<typeof loadWindows>) {
  const pattern = Buffer.from(`${toNamespacedPath(join(path, "*"))}\0`, "utf16le");
  // WIN32_FIND_DATAW: cFileName (260 WCHARs) begins at byte 44.
  const data = Buffer.alloc(592);

  const { result: handle, error: refused } = callWithLastError(
    () => api.FindFirstFileW(pattern, data),
    (found) => found === INVALID_HANDLE,
    api.GetLastError
  );

  if (handle === INVALID_HANDLE) {
    if (refused === 2) return; // ERROR_FILE_NOT_FOUND: no matches.
    throw windowsError(path, refused);
  }

  try {
    let next: { readonly result: number; readonly error: number };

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

      next = callWithLastError(
        () => api.FindNextFileW(handle, data),
        (found) => found === 0,
        api.GetLastError
      );
    } while (next.result);

    if (next.error !== 18) throw windowsError(path, next.error); // ERROR_NO_MORE_FILES
  } finally {
    api.FindClose(handle);
  }
}
