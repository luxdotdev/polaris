import type { Actor } from "../transport/actor.ts";
import { userActor } from "../transport/actor.ts";
import { liveProcessTable, type ProcessTable } from "../platform/processTable.ts";

interface HarnessProcess {
  readonly actor: Actor;
  readonly started: string;
}

/** Registrations carry start time as well as PID, so PID reuse never inherits a Grant. */
export class HarnessProcesses {
  private readonly roots = new Map<number, HarnessProcess>();

  constructor(private readonly table: ProcessTable = liveProcessTable) {}

  register(pid: number, actor: Actor): () => void {
    const entry = { actor, started: this.table.identity(pid).started };
    this.roots.set(pid, entry);

    return () => {
      if (this.roots.get(pid) === entry) this.roots.delete(pid);
    };
  }

  /**
   * One bounded walk per accepted socket. An unreadable or cyclic tree fails closed.
   * Start times are read only for registered roots, which are always this user's.
   */
  actorFor(pid: number): Actor {
    const visited = new Set<number>();

    while (pid > 1) {
      if (!Number.isInteger(pid) || visited.has(pid) || visited.size >= 1024)
        throw new Error("invalid process ancestry");
      visited.add(pid);
      const root = this.roots.get(pid);

      if (root !== undefined) {
        const identity = this.table.identity(pid);

        if (root.started === identity.started) return root.actor;
        pid = identity.parentPid;
      } else {
        pid = this.table.parentPid(pid);
      }
    }

    return userActor;
  }
}

export const harnessProcesses = new HarnessProcesses();
