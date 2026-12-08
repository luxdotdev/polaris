import { spawn } from "node:child_process";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { rmSync } from "node:fs";
import { constants } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { fileURLToPath } from "node:url";

/** The repo's script leases; each is a Host resource (`SCRIPT_RESOURCES`) with capacity 1. */
export const LEASES = ["bench", "smoke", "heavy"] as const;

export type LeaseName = (typeof LEASES)[number];

/** How long a lock directory may sit without its owner's pid before it counts as abandoned. */
const UNOWNED_GRACE_MS = 10_000;

const exitOf = (child: ReturnType<typeof spawn>) =>
  new Promise<number>((resolve) => {
    child.on("exit", (code, signal) =>
      resolve(code ?? (signal === null ? 1 : 128 + constants.signals[signal]))
    );
    child.on("error", () => resolve(127));
  });

/** Runs `argv` under `polaris lease <name>`, forwarding SIGINT and SIGTERM; resolves its exit code. */
const underDaemon = (name: LeaseName, argv: ReadonlyArray<string>) => {
  const source = fileURLToPath(new URL("../apps/daemon/src/main.ts", import.meta.url));

  const cli =
    process.env.POLARIS_BINARY === undefined ? ["bun", source] : [process.env.POLARIS_BINARY];

  const child = spawn(cli[0]!, [...cli.slice(1), "lease", name, "--", ...argv], {
    stdio: "inherit",
  });

  process.on("SIGINT", () => child.kill("SIGINT"));
  process.on("SIGTERM", () => child.kill("SIGTERM"));

  return exitOf(child);
};

export const lockPath = (name: LeaseName, root = "/tmp") => join(root, `polaris-${name}-lock`);

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);

    return true;
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
};

/** A lock whose owner died, or that never got an owner, is removed so the next taker gets it. */
const clearAbandoned = async (path: string) => {
  const pid = Number(await readFile(join(path, "pid"), "utf8").catch(() => ""));

  if (pid > 0) {
    if (alive(pid)) return;
  } else {
    const age = await stat(path).then(
      (s) => Date.now() - s.mtimeMs,
      () => 0
    );

    if (age < UNOWNED_GRACE_MS) return;
  }

  // Renamed aside first, so two takers never both remove a lock one of them just took.
  const aside = `${path}.stale-${process.pid}-${Date.now()}`;

  try {
    await rename(path, aside);
  } catch {
    return;
  }

  await rm(aside, { recursive: true, force: true });
};

/**
 * Takes the local lock outside Polaris: a directory holding its owner's pid. Resolves a release
 * function; a lock left by a dead owner is taken over.
 */
export const takeLocalLock = async (path: string, pollMs = 500): Promise<() => void> => {
  let waiting = false;

  while (true) {
    try {
      await mkdir(path);
      await writeFile(join(path, "pid"), String(process.pid));
      break;
    } catch (error) {
      if (!(error instanceof Error) || !("code" in error) || error.code !== "EEXIST") throw error;
      await clearAbandoned(path);

      if (!waiting) console.error(`waiting on ${path}`);
      waiting = true;
      await setTimeout(pollMs);
    }
  }

  let held = true;

  return () => {
    if (!held) return;
    held = false;
    rmSync(path, { recursive: true, force: true });
  };
};

/** Scripts use their Host's resource under Polaris, or the shared local lock. */
export const takeScriptLease = async (name: LeaseName): Promise<void> => {
  if (process.env.POLARIS_LEASE_HELD === name) return;

  if (process.env.POLARIS_HOST_SOCKET !== undefined)
    process.exit(await underDaemon(name, [process.execPath, ...process.argv.slice(1)]));

  const release = await takeLocalLock(lockPath(name));
  process.once("exit", release);
  process.once("SIGINT", () => {
    release();
    process.exit(130);
  });
  process.once("SIGTERM", () => {
    release();
    process.exit(143);
  });
};

/** `bun run lease <name> -- <command…>`: runs the command holding the lease, exits with its code. */
export const runWithLease = async (args: ReadonlyArray<string>): Promise<number> => {
  const [name, separator, ...command] = args;

  const lease = LEASES.find((known) => known === name);

  if (lease === undefined || separator !== "--" || command.length === 0) {
    console.error(`usage: bun run lease <${LEASES.join("|")}> -- <command> [args...]`);

    return 2;
  }

  if (process.env.POLARIS_LEASE_HELD === lease)
    return exitOf(spawn(command[0]!, command.slice(1), { stdio: "inherit" }));

  if (process.env.POLARIS_HOST_SOCKET !== undefined) return underDaemon(lease, command);

  const release = await takeLocalLock(
    lockPath(lease, process.env.POLARIS_LEASE_LOCK_DIR ?? "/tmp")
  );

  try {
    const child = spawn(command[0]!, command.slice(1), {
      stdio: "inherit",
      env: { ...process.env, POLARIS_LEASE_HELD: lease },
    });

    process.on("SIGINT", () => child.kill("SIGINT"));
    process.on("SIGTERM", () => child.kill("SIGTERM"));

    return await exitOf(child);
  } finally {
    release();
  }
};

if (import.meta.main) process.exit(await runWithLease(process.argv.slice(2)));
