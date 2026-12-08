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
  private readonly groups = new Map<number, string | undefined>();
  private readonly retiredGroups = new Set<number>();

  constructor(
    private readonly pid: number,
    private readonly table = darwinTable
  ) {
    this.started = table.status(pid)?.started;

    if (table.signalGroup !== undefined) this.groups.set(pid, this.started);
  }

  remember(owned: ReadonlyArray<readonly [number, string]>, watch?: (pid: number) => void): number {
    let recovered = 0;

    for (const [pid, started] of owned) {
      if (pid === this.pid || this.descendants.get(pid) === started) continue;
      const status = this.table.status(pid);

      if (status?.started !== started || status.dead) continue;
      this.descendants.set(pid, started);
      this.rememberGroup(pid, started, status.group);
      watch?.(pid);

      if (status.parentPid === 1) recovered++;
    }

    return recovered;
  }

  private rememberGroup(pid: number, started: string, group: number): void {
    if (this.table.signalGroup !== undefined && pid === group && !this.retiredGroups.has(pid))
      this.groups.set(pid, started);
  }

  refreshGroups(): void {
    for (const [pid, started] of this.descendants) {
      const status = this.table.status(pid);

      if (status?.started === started && !status.dead)
        this.rememberGroup(pid, started, status.group);
    }

    this.pruneToolGroups();
  }

  private pruneToolGroups(): void {
    for (const [pgid, started] of this.groups)
      if (pgid !== this.pid) this.signalGroup(pgid, started, 0);
  }

  capture(watch?: (pid: number, parent: number) => void): void {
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

      this.rememberGroup(parent, started, status.group);

      this.captureChildren(parent, parents, watch);
    }
  }

  private captureChildren(
    parent: number,
    parents: Array<number>,
    watch?: (pid: number, parent: number) => void
  ): void {
    for (const pid of this.table.children(parent)) {
      const status = this.table.status(pid);

      if (status?.parentPid !== parent || pid <= 1 || pid === this.pid) continue;

      if (!status.dead) this.rememberGroup(pid, status.started, status.group);

      if (this.descendants.get(pid) !== status.started) {
        this.descendants.set(pid, status.started);
        watch?.(pid, parent);
      }

      parents.push(pid);
    }
  }

  private signalGroup(pgid: number, started: string | undefined, signal: NodeJS.Signals | 0) {
    const leader = this.table.status(pgid);

    // A group's ID stays reserved while any member remains; never revisit an observed-empty group.
    const reused =
      leader !== undefined &&
      (leader.started !== started || (pgid === this.pid && leader.group !== pgid));

    const result = reused ? "absent" : (this.table.signalGroup?.(pgid, signal) ?? "absent");

    if (result === "absent") {
      this.groups.delete(pgid);
      this.retiredGroups.add(pgid);
    }

    return result;
  }

  hasRemainingGroup(): boolean {
    let remaining = false;

    for (const [pgid, started] of this.groups)
      if (this.signalGroup(pgid, started, 0) !== "absent") remaining = true;

    return remaining;
  }

  signal(signal: NodeJS.Signals): void {
    const signalled = new Set<number>();

    for (const [pgid, started] of this.groups)
      if (this.signalGroup(pgid, started, signal) === "sent") signalled.add(pgid);

    this.signalDescendants(signal, signalled);
  }

  signalDescendants(signal: NodeJS.Signals, skipGroups?: ReadonlySet<number>): void {
    for (const [pid, started] of this.descendants) {
      const status = this.table.status(pid);

      if (status?.started !== started || status.dead || skipGroups?.has(status.group)) continue;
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
  capture = () => tree.capture(),
  killGraceMs = 1_500
): Promise<boolean> => {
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
