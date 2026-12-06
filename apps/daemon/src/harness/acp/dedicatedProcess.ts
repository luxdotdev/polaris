import { killTree } from "../../platform/processes.ts";
import { processChildren, processStatus } from "../processTable.ts";

const signalProcess = (pid: number, signal: NodeJS.Signals): void => {
  try {
    process.kill(pid, signal);
  } catch {
    // A process can exit between the identity check and the signal.
  }
};

const liveTable = { children: processChildren, status: processStatus, signal: signalProcess };

/** Retains identities through reparenting and checks them again before signalling. */
export class DedicatedProcessTree {
  private readonly descendants = new Map<number, string>();
  private readonly started: string | undefined;

  constructor(
    private readonly pid: number,
    private readonly table = liveTable
  ) {
    this.started = table.status(pid)?.started;
  }

  capture(): void {
    const parents = [this.pid, ...this.descendants.keys()];
    const visited = new Set<number>();

    for (const parent of parents) {
      if (visited.has(parent)) continue;
      visited.add(parent);
      const started = parent === this.pid ? this.started : this.descendants.get(parent);

      if (started === undefined || this.table.status(parent)?.started !== started) continue;

      for (const pid of this.table.children(parent)) {
        const status = this.table.status(pid);

        if (status?.parentPid !== parent || pid <= 1 || pid === this.pid) continue;
        this.descendants.set(pid, status.started);
        parents.push(pid);
      }
    }
  }

  signal(signal: NodeJS.Signals): void {
    const root = this.table.status(this.pid);
    const groupOwned = root === undefined || root.started === this.started;

    if (groupOwned) this.table.signal(-this.pid, signal);

    for (const [pid, started] of this.descendants) {
      const status = this.table.status(pid);

      if (status?.started !== started || status.dead) continue;

      if (!groupOwned || status.group !== this.pid) this.table.signal(pid, signal);
    }
  }

  hasLiveDescendants(): boolean {
    for (const [pid, started] of this.descendants) {
      const status = this.table.status(pid);

      if (status?.started === started && !status.dead) return true;
    }

    return false;
  }
}

type Child = Pick<Bun.Subprocess, "pid" | "exitCode" | "signalCode">;

const running = (child: Child): boolean => child.exitCode === null && child.signalCode === null;

/** taskkill needs a live root. After exit the PID may already name another process. */
export const stopWindowsTree = (child: Child, kill = killTree): Promise<void> =>
  running(child) ? kill(child.pid) : Promise.resolve();

const waitFor = async (done: () => boolean, deadline: number): Promise<void> => {
  while (!done() && performance.now() < deadline) await Bun.sleep(10);
};

/** Starts synchronously so callers can signal every dedicated Harness before waiting. */
export const stopPosixTree = async (child: Child, tree: DedicatedProcessTree): Promise<void> => {
  const stopped = () => !running(child) && !tree.hasLiveDescendants();
  const start = performance.now();
  tree.capture();

  if (running(child)) {
    tree.signal("SIGTERM");
    await waitFor(stopped, start + 1000);
    tree.capture();
  }

  // Also reaches the original group after an unexpected root exit.
  tree.signal("SIGKILL");
  await waitFor(stopped, start + 2000);
};
