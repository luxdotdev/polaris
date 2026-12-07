import { dlopen } from "bun:ffi";
import { constants } from "node:os";
import { libcPath } from "../../platform/index.ts";
import { processChildren, processStatus } from "../processTable.ts";
import { DedicatedProcessTree, running, TERM_GRACE_MS, type Child } from "./dedicatedProcess.ts";
import { openPidFdTable, signalPinned } from "./pidfd.ts";

const PR_SET_CHILD_SUBREAPER = 36;

const WNOHANG = 1;

/** Only the dedicated supervisor adopts orphans, never the Daemon or another session. */
export const becomeSubreaper = () => {
  const pidfds = openPidFdTable();

  const { symbols } = dlopen(libcPath(), {
    prctl: { args: ["i32", "u64", "u64", "u64", "u64"], returns: "i32" },
    waitpid: { args: ["i32", "ptr", "i32"], returns: "i32" },
  });

  if (symbols.prctl(PR_SET_CHILD_SUBREAPER, 1n, 0n, 0n, 0n) !== 0)
    throw new Error("Could not make the ACP supervisor a Linux child subreaper");

  const reapAdopted = (child: Child) => {
    if (!running(child)) {
      let status: number;

      do status = symbols.waitpid(-1, null, WNOHANG);
      while (status > 0);

      return status === 0;
    }

    let remaining = false;

    for (const pid of processChildren(process.pid)) {
      // Bun owns the agent's wait status. Only reap children that the kernel reparented here.
      if (pid === child.pid && running(child)) continue;

      if (processStatus(pid)?.parentPid !== process.pid) continue;

      if (symbols.waitpid(pid, null, WNOHANG) === 0) remaining = true;
    }

    return remaining;
  };

  return (child: Child) => {
    const tree = new DedicatedProcessTree(process.pid, {
      children: processChildren,
      status: processStatus,
      signal: (pid, signal, started) => {
        if (started === undefined || (signal !== "SIGTERM" && signal !== "SIGKILL")) return;
        signalPinned(pidfds, pid, started, constants.signals[signal]);
      },
    });

    const reap = () => void reapAdopted(child);
    process.on("SIGCHLD", reap);
    reap();

    return async () => {
      try {
        tree.capture();
        tree.signalDescendants("SIGTERM");

        if (running(child) || reapAdopted(child)) await Bun.sleep(TERM_GRACE_MS);

        // Killing a parent may expose more adopted children; keep the reaper alive until none remain.
        while (running(child) || reapAdopted(child)) {
          tree.capture();
          tree.signalDescendants("SIGKILL");
          await Bun.sleep(20);
        }
      } finally {
        process.off("SIGCHLD", reap);
      }
    };
  };
};
