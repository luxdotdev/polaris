import { processChildren, processStatus } from "../processTable.ts";

const signalProcess = (pid: number, signal: NodeJS.Signals): void => {
  try {
    process.kill(pid, signal);
  } catch {
    // A process can exit between the identity check and the signal.
  }
};

interface TreeTable {
  readonly children: typeof processChildren;
  readonly status: typeof processStatus;
  readonly signal: (pid: number, signal: NodeJS.Signals, started?: string) => void;
}

const liveTable: TreeTable = {
  children: processChildren,
  status: processStatus,
  signal: signalProcess,
};

/** Retains identities through reparenting and checks them again before signalling. */
export class OwnedProcessTree {
  private readonly descendants = new Map<number, string>();
  private readonly started: string | undefined;

  constructor(
    private readonly pid: number,
    private readonly table = liveTable
  ) {
    this.started = table.status(pid)?.started;
  }

  remember(owned: ReadonlyArray<readonly [number, string]>): void {
    for (const [pid, started] of owned) {
      if (pid !== this.pid) this.descendants.set(pid, started);
    }
  }

  capture(watch?: (pid: number) => void): void {
    const parents = [this.pid, ...this.descendants.keys()];
    const visited = new Set<number>();

    for (const parent of parents) {
      if (visited.has(parent)) continue;
      visited.add(parent);
      const started = parent === this.pid ? this.started : this.descendants.get(parent);

      const status = this.table.status(parent);

      if (started === undefined || status?.started !== started || status.dead) {
        this.descendants.delete(parent);
        continue;
      }

      for (const pid of this.table.children(parent)) {
        const status = this.table.status(pid);

        if (status?.parentPid !== parent || pid <= 1 || pid === this.pid) continue;

        if (this.descendants.get(pid) !== status.started) {
          this.descendants.set(pid, status.started);
          watch?.(pid);
        }

        parents.push(pid);
      }
    }
  }

  signal(signal: NodeJS.Signals): void {
    const root = this.table.status(this.pid);

    const groupOwned =
      root !== undefined && root.started === this.started && root.group === this.pid;

    if (groupOwned) this.table.signal(-this.pid, signal);
    this.signalDescendants(signal, groupOwned ? this.pid : undefined);
  }

  signalDescendants(signal: NodeJS.Signals, skipGroup?: number): void {
    for (const [pid, started] of this.descendants) {
      const status = this.table.status(pid);

      if (status?.started !== started || status.dead || status.group === skipGroup) continue;
      this.table.signal(pid, signal, started);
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

export type Child = Pick<Bun.Subprocess, "pid" | "exitCode" | "signalCode">;

export const running = (child: Child): boolean =>
  child.exitCode === null && child.signalCode === null;

export const TERM_GRACE_MS = 150;

const waitFor = async (done: () => boolean, deadline: number): Promise<void> => {
  while (!done() && performance.now() < deadline) await Bun.sleep(10);
};

/** Starts synchronously so callers can signal every dedicated Harness before waiting. */
export const stopPosixTree = async (
  child: Child,
  tree: OwnedProcessTree,
  scan = () => {}
): Promise<boolean> => {
  const capture = () => {
    scan();
    tree.capture();
  };

  const stopped = () => !running(child) && !tree.hasLiveDescendants();
  capture();

  if (stopped()) return true;
  tree.signal("SIGTERM");
  await waitFor(stopped, performance.now() + TERM_GRACE_MS);
  capture();

  const deadline = performance.now() + 1500;

  while (!stopped() && performance.now() < deadline) {
    tree.signal("SIGKILL");
    await waitFor(stopped, Math.min(deadline, performance.now() + TERM_GRACE_MS));
    capture();
  }

  return stopped();
};
