import { Schema } from "effect";
import { processChildren, processStatus } from "../processTable.ts";

type GroupResult = "absent" | "sent" | "unconfirmed";

const isMissing = Schema.is(Schema.Struct({ code: Schema.Literal("ESRCH") }));

const signalGroup = (pgid: number, signal: NodeJS.Signals | 0): GroupResult => {
  try {
    return process.kill(-pgid, signal) ? "sent" : "unconfirmed";
  } catch (error) {
    return isMissing(error) ? "absent" : "unconfirmed";
  }
};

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
  readonly signalGroup?: typeof signalGroup;
}

const darwinTable: TreeTable = {
  children: processChildren,
  status: processStatus,
  signal: signalProcess,
  signalGroup,
};

/** Retains identities through reparenting and checks them again before signalling. */
export class OwnedProcessTree {
  private readonly descendants = new Map<number, string>();
  private readonly started: string | undefined;
  private groupGone = false;

  constructor(
    private readonly pid: number,
    private readonly table = darwinTable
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

  private signalGroup(signal: NodeJS.Signals | 0): GroupResult {
    if (this.groupGone || this.table.signalGroup === undefined) return "absent";
    const root = this.table.status(this.pid);

    // The detached group's ID stays reserved while any member remains.
    const reused = root !== undefined && (root.started !== this.started || root.group !== this.pid);
    const result = reused ? "absent" : this.table.signalGroup(this.pid, signal);
    this.groupGone = result === "absent";

    return result;
  }

  hasRemainingGroup(): boolean {
    return this.signalGroup(0) !== "absent";
  }

  signal(signal: NodeJS.Signals): void {
    const groupSignalled = this.signalGroup(signal) === "sent";
    this.signalDescendants(signal, groupSignalled ? this.pid : undefined);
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

export const running = (child: Pick<Child, "exitCode" | "signalCode">): boolean =>
  child.exitCode === null && child.signalCode === null;

export const TERM_GRACE_MS = 150;

const waitFor = async (done: () => boolean, deadline: number): Promise<void> => {
  while (!done() && performance.now() < deadline) await Bun.sleep(10);
};

/** Starts synchronously so callers can signal every dedicated Harness before waiting. */
export const stopPosixTree = async (
  child: Child,
  tree: OwnedProcessTree,
  scan = () => {},
  killGraceMs = 1_500
): Promise<boolean> => {
  const capture = () => {
    scan();
    tree.capture();
  };

  const stopped = () => !running(child) && !tree.hasRemainingGroup() && !tree.hasLiveDescendants();
  capture();

  if (stopped()) return true;
  tree.signal("SIGTERM");
  await waitFor(stopped, performance.now() + TERM_GRACE_MS);
  capture();

  const deadline = performance.now() + killGraceMs;

  while (!stopped() && performance.now() < deadline) {
    tree.signal("SIGKILL");
    await waitFor(stopped, Math.min(deadline, performance.now() + TERM_GRACE_MS));
    capture();
  }

  return stopped();
};
