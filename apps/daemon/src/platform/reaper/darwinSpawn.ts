import { CString, dlopen, ptr } from "bun:ffi";
import { libcPathOf } from "../detect.ts";
import { DARWIN_OWNER_READY, supervisorArgs } from "./launchArgs.ts";

const POSIX_SPAWN_SETEXEC = 0x0040;

const POSIX_SPAWN_CLOEXEC_DEFAULT = 0x4000;

const CHANNEL_FD = "NODE_CHANNEL_FD";

const CHANNEL_MODE = "NODE_CHANNEL_SERIALIZATION_MODE";

const open = () =>
  dlopen(libcPathOf({ os: "darwin", arch: process.arch, libc: "none" }), {
    getenv: { args: ["ptr"], returns: "ptr" },
    posix_spawn: { args: ["ptr", "ptr", "ptr", "ptr", "ptr", "ptr"], returns: "i32" },
    posix_spawnattr_init: { args: ["ptr"], returns: "i32" },
    posix_spawnattr_destroy: { args: ["ptr"], returns: "i32" },
    posix_spawnattr_setflags: { args: ["ptr", "i16"], returns: "i32" },
    posix_spawn_file_actions_init: { args: ["ptr"], returns: "i32" },
    posix_spawn_file_actions_destroy: { args: ["ptr"], returns: "i32" },
    posix_spawn_file_actions_addinherit_np: { args: ["ptr", "i32"], returns: "i32" },
    responsibility_spawnattrs_setdisclaim: { args: ["ptr", "bool"], returns: "i32" },
  });

const check = (operation: string, errno: number): void => {
  if (errno !== 0) throw new Error(`${operation} failed (errno ${errno})`);
};

const cStrings = (values: ReadonlyArray<string>) => {
  if (values.some((value) => value.includes("\0"))) throw new Error("NUL in process arguments");
  const bytes = Buffer.from(`${values.join("\0")}\0`);
  const address = ptr(bytes);
  const pointers = new BigUint64Array(values.length + 1);
  let offset = 0;

  for (const [i, value] of values.entries()) {
    pointers[i] = BigInt(address + offset);
    offset += Buffer.byteLength(value) + 1;
  }

  return { bytes, pointers };
};

// Bun hides the channel variables from process.env, but libc retains the original values.
const channelFd = (native: ReturnType<typeof open>["symbols"]): number => {
  const pointer = native.getenv(Buffer.from(`${CHANNEL_FD}\0`));
  const fd = pointer === null ? NaN : Number(new CString(pointer).toString());

  if (!Number.isInteger(fd) || fd < 3 || fd > 0x7fff_ffff)
    throw new Error("The macOS process supervisor has no IPC descriptor");

  return fd;
};

/** Re-executes the gated supervisor as its own responsibility owner (ADR 0129). */
export const becomeDarwinOwner = (args: ReadonlyArray<string>): never => {
  const library = open();
  const native = library.symbols;
  const attr = new BigUint64Array(1);
  const files = new BigUint64Array(1);
  const argv = cStrings([process.execPath, ...supervisorArgs(), DARWIN_OWNER_READY, ...args]);

  try {
    const fd = channelFd(native);

    const envp = cStrings([
      ...Object.entries(process.env).flatMap(([key, value]) =>
        value === undefined ? [] : [`${key}=${value}`]
      ),
      `${CHANNEL_FD}=${fd}`,
      `${CHANNEL_MODE}=json`,
    ]);

    check("posix_spawnattr_init", native.posix_spawnattr_init(attr));
    check("posix_spawn_file_actions_init", native.posix_spawn_file_actions_init(files));
    check(
      "responsibility_spawnattrs_setdisclaim",
      native.responsibility_spawnattrs_setdisclaim(attr, true)
    );
    check(
      "posix_spawnattr_setflags",
      native.posix_spawnattr_setflags(attr, POSIX_SPAWN_SETEXEC | POSIX_SPAWN_CLOEXEC_DEFAULT)
    );

    for (const inherited of [0, 1, 2, fd]) {
      check(
        "posix_spawn_file_actions_addinherit_np",
        native.posix_spawn_file_actions_addinherit_np(files, inherited)
      );
    }

    const errno = native.posix_spawn(null, argv.bytes, files, attr, argv.pointers, envp.pointers);
    // Keep the storage for envp's pointers alive through the native call.
    envp.bytes.fill(0);
    check("posix_spawn", errno);
    throw new Error("posix_spawn returned after replacing the process");
  } finally {
    if (files[0]) native.posix_spawn_file_actions_destroy(files);

    if (attr[0]) native.posix_spawnattr_destroy(attr);
    library.close();
  }
};
