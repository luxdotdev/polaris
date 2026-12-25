import { constants } from "node:os";
import { processChildren, processStatus } from "../processTable.ts";
import { openPidFdTable, signalPinned } from "./pidfd.ts";
import { OwnedProcessTree } from "./tree.ts";

/** Signals only through identity-checked pidfds; Linux needs no process groups to find a tree. */
export const linuxProcessTree = (pid: number, pidfds: ReturnType<typeof openPidFdTable>) =>
  new OwnedProcessTree(pid, {
    children: processChildren,
    status: processStatus,
    signal: (target, signal, started) => {
      if (started === undefined || (signal !== "SIGTERM" && signal !== "SIGKILL")) return;
      signalPinned(pidfds, target, started, constants.signals[signal]);
    },
  });
