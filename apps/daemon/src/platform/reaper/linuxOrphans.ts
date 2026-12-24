import { readdirSync, readFileSync } from "node:fs";
import { processStatus } from "../processTable.ts";
import { linuxProcessTree } from "./linuxTree.ts";
import { OWNER_VARIABLE } from "./messages.ts";
import { openPidFdTable } from "./pidfd.ts";
import { stopPosixTree } from "./tree.ts";

/** No process has this pid, so the tree holds only what the scan finds. */
const NO_ROOT = 0;

const carries = (pid: number, entry: string): boolean => {
  try {
    return readFileSync(`/proc/${pid}/environ`, "latin1").split("\0").includes(entry);
  } catch {
    // It exited, or belongs to another user.
    return false;
  }
};

/** Live processes started with this owner in their environment, with their start times. */
const ownedBy = (owner: string): Array<readonly [number, string]> => {
  const entry = `${OWNER_VARIABLE}=${owner}`;

  return readdirSync("/proc").flatMap((name) => {
    const pid = Number(name);

    if (!Number.isInteger(pid)) return [];
    // Read first: a pid reused after the match then fails the identity check before a signal.
    const status = processStatus(pid);

    return status !== undefined && !status.dead && carries(pid, entry)
      ? [[pid, status.started] as const]
      : [];
  });
};

/** Stops what a killed supervisor left behind: every process with its owner, and their children. */
export const stopLinuxOrphans = async (
  supervisor: Parameters<typeof stopPosixTree>[0],
  owner: string
): Promise<void> => {
  const tree = linuxProcessTree(NO_ROOT, openPidFdTable());

  await stopPosixTree(supervisor, tree, () => {
    tree.remember(ownedBy(owner));
    tree.capture();
  });
};
