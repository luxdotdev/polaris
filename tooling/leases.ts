import { spawn, type SpawnOptions } from "node:child_process";
import { closeSync, constants, fstatSync, openSync } from "node:fs";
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

/** Runs `argv` under `polaris lease <name>`; resolves its exit code. */
const underDaemon = (name: LeaseName, argv: ReadonlyArray<string>) => {
  const source = fileURLToPath(new URL("../apps/daemon/src/main.ts", import.meta.url));

  const cli =
    process.env.POLARIS_BINARY === undefined ? ["bun", source] : [process.env.POLARIS_BINARY];

  return run([...cli, "lease", name, "--", ...argv]);
};

export const lockPath = (name: LeaseName, root = "/tmp") => join(root, `polaris-${name}.lock`);

const LOCK_EX = 2;

const LOCK_NB = 4;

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

/**
 * Opens the lock file without blocking (a FIFO there) or following a symlink, and refuses
 * anything but a regular file of this user's.
 */
const openOwnLockFile = (path: string) => {
  const refused = new LocalLeaseRefused(
    `${path} is not a lock file of this user's; remove it and run again`
  );

  let fd: number;

  try {
    fd = openSync(path, OPEN_LOCK, 0o600);
  } catch {
    throw refused;
  }

  const facts = fstatSync(fd);

  if (!facts.isFile() || facts.uid !== process.getuid?.()) {
    closeSync(fd);

    throw refused;
  }

  return fd;
};

/** A held local lock: its open file, which a child inherits to hold the lock with it. */
export interface LocalLock {
  readonly fd: number;
  readonly release: () => void;
}

/**
 * Takes the local lock outside Polaris: an exclusive `flock` on `path`. The kernel drops it when
 * every process holding the file's descriptor has exited, so a dead holder never leaves it behind.
 */
export const takeLocalLock = async (path: string, pollMs = 100): Promise<LocalLock> => {
  if (process.platform === "win32") throw new LocalLeaseRefused(WINDOWS_REFUSAL);

  const library = await libc();
  const fd = openOwnLockFile(path);
  let waiting = false;

  while (library.symbols.flock(fd, LOCK_EX | LOCK_NB) !== 0) {
    if (!waiting) console.error(`waiting on ${path}`);
    waiting = true;
    await setTimeout(pollMs);
  }

  library.close();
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

/** `bun run lease <name> -- <command…>`: runs the command holding the lease, exits with its code. */
export const runWithLease = async (args: ReadonlyArray<string>): Promise<number> => {
  const [name, separator, ...command] = args;

  const lease = LEASES.find((known) => known === name);

  if (lease === undefined || separator !== "--" || command.length === 0) {
    console.error(`usage: bun run lease <${LEASES.join("|")}> -- <command> [args...]`);

    return 2;
  }

  if (process.env.POLARIS_LEASE_HELD === lease) return run(command);

  if (process.env.POLARIS_HOST_SOCKET !== undefined) return underDaemon(lease, command);

  let lock: LocalLock;

  try {
    lock = await takeLocalLock(lockPath(lease, process.env.POLARIS_LEASE_LOCK_DIR ?? "/tmp"));
  } catch (error) {
    if (!(error instanceof LocalLeaseRefused)) throw error;
    console.error(`bun run lease: ${error.message}`);

    return 1;
  }

  try {
    // fd 3 shares the locked file: the lock lasts while this wrapper or the command lives.
    return await run(command, {
      stdio: ["inherit", "inherit", "inherit", lock.fd],
      env: { ...process.env, POLARIS_LEASE_HELD: lease },
    });
  } finally {
    lock.release();
  }
};

/**
 * A script's own lease: runs the script again under `bun run lease <name>` and exits with its
 * code, or returns when it already holds the lease. A script running under Node asks Bun.
 */
export const takeScriptLease = async (name: LeaseName): Promise<void> => {
  if (process.env.POLARIS_LEASE_HELD === name) return;
  const args = [name, "--", process.execPath, ...process.argv.slice(1)];

  process.exit(
    await (process.versions.bun === undefined ? run(["bun", SELF, ...args]) : runWithLease(args))
  );
};

if (import.meta.main) process.exit(await runWithLease(process.argv.slice(2)));
