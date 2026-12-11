/**
 * Process-tree cleanup for `watchdog.ts` and `tear.ts`: POSIX parallel workers
 * and Tear host processes lead their own process groups, so killing only the
 * child pid can leave grandchildren running.
 */
import { spawnSync, type ChildProcess } from "node:child_process";

/** Every process below `root`, from `ps` (POSIX). */
const descendants = (root: number): ReadonlyArray<number> => {
  const listing = spawnSync("ps", ["-A", "-o", "pid=,ppid="], { encoding: "utf8" }).stdout ?? "";
  const children = new Map<number, Array<number>>();

  for (const line of listing.split("\n")) {
    const [pid, ppid] = line.trim().split(/\s+/).map(Number);

    if (pid && ppid) children.set(ppid, [...(children.get(ppid) ?? []), pid]);
  }

  const found: Array<number> = [];

  for (let queue = [root]; queue.length > 0;) {
    const next = queue.flatMap((pid) => children.get(pid) ?? []);

    found.push(...next);
    queue = next;
  }

  return found;
};

/** Signals `child` and every process group below it; uses `taskkill` on Windows. */
export const killProcessTree = (child: ChildProcess, signal: NodeJS.Signals): void => {
  if (!child.pid) return;

  // Windows has no process groups: taskkill ends the child and every worker below it.
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore" });

    return;
  }

  for (const pid of [child.pid, ...descendants(child.pid)]) {
    try {
      process.kill(-pid, signal);
    } catch {
      // Not a group leader, or already gone.
    }
  }
};
