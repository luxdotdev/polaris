import { spawn, type SpawnOptions } from "node:child_process";
import { closeSync, constants, fstatSync, lstatSync, openSync } from "node:fs";
import { constants as os } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";

/** The repo's script leases; each is a Host resource (`SCRIPT_RESOURCES`) with capacity 1. */
export const LEASES = ["bench", "smoke", "heavy"] as const;

export type LeaseName = (typeof LEASES)[number];

const exitOf = (child: ReturnType<typeof spawn>) =>
  new Promise<number>((resolve) => {
    child.on("exit", (code, signal) =>
      resolve(code ?? (signal === null ? 1 : 128 + os.signals[signal]))
    );
    child.on("error", () => resolve(127));
  });

/** Runs `argv`, forwarding SIGINT and SIGTERM; resolves its exit code. */
const run = (argv: ReadonlyArray<string>, options: SpawnOptions = {}) => {
  const child = spawn(argv[0]!, argv.slice(1), { stdio: "inherit", ...options });

  process.on("SIGINT", () => child.kill("SIGINT"));
  process.on("SIGTERM", () => child.kill("SIGTERM"));

  return exitOf(child);
};

const SELF = fileURLToPath(import.meta.url);

export const lockPath = (name: LeaseName, root = process.env.POLARIS_LEASE_LOCK_DIR ?? "/tmp") =>
  join(root, `polaris-${name}.lock`);

/** Set beside `POLARIS_LEASE_HELD` once the local lock is held too, which `polaris lease` never does. */
const heldEnv = (name: LeaseName) => ({
  ...process.env,
  POLARIS_LEASE_HELD: name,
  POLARIS_LEASE_LOCAL: name,
});

const LOCK_SH = 1;

const LOCK_EX = 2;

const LOCK_NB = 4;

const POLL_MS = 100;

/** Loads `bun:ffi` on use: Node, which runs the Desktop smokes, can't import it. */
const libc = async () => {
  const { dlopen } = await import("bun:ffi");

  return dlopen(process.platform === "darwin" ? "/usr/lib/libSystem.B.dylib" : "libc.so.6", {
    flock: { args: ["i32", "i32"], returns: "i32" },
  });
};

/** The local lock can't be taken here; its message says why and what to do instead. */
export class LocalLeaseRefused extends Error {}

const WINDOWS_REFUSAL =
  "Windows has no local lease yet: a lock there would outlive a killed holder. Run the command without `bun run lease`.";

const OPEN_LOCK =
  constants.O_RDONLY | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK;

const notOurs = (path: string) =>
  new LocalLeaseRefused(`${path} is not a lock file of this user's; remove it and run again`);

/**
 * Opens the lock file without blocking (a FIFO there) or following a symlink, and refuses
 * anything but a regular file of this user's.
 */
const openOwnLockFile = (path: string) => {
  let fd: number;

  try {
    fd = openSync(path, OPEN_LOCK, 0o600);
  } catch {
    throw notOurs(path);
  }

  const facts = fstatSync(fd);

  if (!facts.isFile() || facts.uid !== process.getuid?.()) {
    closeSync(fd);

    throw notOurs(path);
  }

  return fd;
};

/** A held local lock: its open file, which a child inherits to hold the lock with it. */
export interface LocalLock {
  readonly fd: number;
  readonly release: () => void;
}

type LockMode = "exclusive" | "shared";

/** Waits for a `flock` on the open file `fd`, saying so once; gives up when `abandoned` says to. */
const flockWhenFree = async (
  fd: number,
  path: string,
  mode: LockMode,
  abandoned: () => boolean = () => false
): Promise<boolean> => {
  const library = await libc();
  const operation = (mode === "shared" ? LOCK_SH : LOCK_EX) | LOCK_NB;
  let waiting = false;

  try {
    while (library.symbols.flock(fd, operation) !== 0) {
      if (abandoned()) return false;

      if (!waiting) console.error(`waiting on ${path}`);
      waiting = true;
      await setTimeout(POLL_MS);
    }

    return true;
  } finally {
    library.close();
  }
};

/**
 * Takes the local lock, a `flock` on `path`: exclusive outside Polaris, shared for a run that
 * already holds the Daemon's lease. The kernel drops it when every process holding the file's
 * descriptor has exited, so a dead holder never leaves it behind.
 */
export const takeLocalLock = async (path: string, mode: LockMode): Promise<LocalLock> => {
  if (process.platform === "win32") throw new LocalLeaseRefused(WINDOWS_REFUSAL);

  const fd = openOwnLockFile(path);
  await flockWhenFree(fd, path, mode);
  let held = true;

  return {
    fd,
    release: () => {
      if (!held) return;
      held = false;
      closeSync(fd);
    },
  };
};

/**
 * Opens the lock file, has Bun lock that descriptor, then becomes the command in the same process:
 * the one the Daemon watches, so killing any wrapper never frees a lease the command still uses.
 */
const LOCK_THEN_EXEC = 'exec 3<"$1" && "$2" "$3" --share-inherited "$1" && shift 3 && exec "$@"';

/**
 * Runs `argv` under `polaris lease <name>`, whose resource says how many may run, and shares the
 * local lock meanwhile, which keeps out every run that can't see the Daemon (ENG-1743).
 */
const underDaemon = (name: LeaseName, argv: ReadonlyArray<string>) => {
  const source = fileURLToPath(new URL("../apps/daemon/src/main.ts", import.meta.url));

  const cli =
    process.env.POLARIS_BINARY === undefined ? ["bun", source] : [process.env.POLARIS_BINARY];

  const path = lockPath(name);
  // Creates and checks the file, so the shell's plain open below can't follow a link or block.
  closeSync(openOwnLockFile(path));
  const locked = ["/bin/sh", "-c", LOCK_THEN_EXEC, "polaris-lease", path, process.execPath, SELF];

  return run([...cli, "lease", name, "--", ...locked, ...argv], {
    env: { ...process.env, POLARIS_LEASE_LOCAL: name },
  });
};

const INHERITED_FD = 3;

/** `--share-inherited <path>`: locks the caller's open file on fd 3, which stays locked after this exits. */
const shareInherited = async (path: string): Promise<number> => {
  const opened = fstatSync(INHERITED_FD);
  const named = lstatSync(path);

  if (!named.isFile() || opened.ino !== named.ino || opened.dev !== named.dev) {
    console.error(`bun run lease: ${notOurs(path).message}`);

    return 1;
  }

  const parent = process.ppid;
  // A stopped wait leaves this process behind: it must not take the lock for nobody.
  const orphaned = () => process.ppid !== parent;

  return (await flockWhenFree(INHERITED_FD, path, "shared", orphaned)) ? 0 : 1;
};

/** Runs `command` holding the local lock and says why when it can't be taken. */
const underLocalLock = async (name: LeaseName, mode: LockMode, command: ReadonlyArray<string>) => {
  const lock = await takeLocalLock(lockPath(name), mode);

  try {
    // fd 3 shares the locked file: the lock lasts while this wrapper or the command lives.
    return await run(command, {
      stdio: ["inherit", "inherit", "inherit", lock.fd],
      env: heldEnv(name),
    });
  } finally {
    lock.release();
  }
};

/** Both locks held, only the Daemon's (a plain `polaris lease` around this run), or neither. */
const leaseAndRun = (name: LeaseName, command: ReadonlyArray<string>): Promise<number> => {
  if (process.env.POLARIS_LEASE_HELD === name)
    return process.env.POLARIS_LEASE_LOCAL === name
      ? run(command)
      : underLocalLock(name, "shared", command);

  return process.env.POLARIS_HOST_SOCKET === undefined
    ? underLocalLock(name, "exclusive", command)
    : underDaemon(name, command);
};

/** `bun run lease <name> -- <command…>`: runs the command holding the lease, exits with its code. */
export const runWithLease = async (args: ReadonlyArray<string>): Promise<number> => {
  const [name, separator, ...command] = args;

  const lease = LEASES.find((known) => known === name);

  if (lease === undefined || separator !== "--" || command.length === 0) {
    console.error(`usage: bun run lease <${LEASES.join("|")}> -- <command> [args...]`);

    return 2;
  }

  try {
    return await leaseAndRun(lease, command);
  } catch (error) {
    if (!(error instanceof LocalLeaseRefused)) throw error;
    console.error(`bun run lease: ${error.message}`);

    return 1;
  }
};

/**
 * A script's own lease: runs the script again under `bun run lease <name>` and exits with its
 * code, or returns when it already holds the lease. A script running under Node asks Bun.
 */
export const takeScriptLease = async (name: LeaseName): Promise<void> => {
  if (process.env.POLARIS_LEASE_HELD === name && process.env.POLARIS_LEASE_LOCAL === name) return;
  const args = [name, "--", process.execPath, ...process.argv.slice(1)];

  process.exit(
    await (process.versions.bun === undefined ? run(["bun", SELF, ...args]) : runWithLease(args))
  );
};

const main = (args: ReadonlyArray<string>) =>
  args[0] === "--share-inherited" && args[1] !== undefined
    ? shareInherited(args[1])
    : runWithLease(args);

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
