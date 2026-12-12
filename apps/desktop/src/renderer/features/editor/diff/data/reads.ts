/** Each diff tab's read (04-9), outside the tab, so a tab shown again keeps what it read. */
import { createMachineStore } from "@polaris/view-state";
import { diffReadMachine } from "../model/read.ts";
import { type DiffTarget, diffTabId } from "../model/target.ts";

export const reads = createMachineStore(diffReadMachine);

const tabPrefix = (hostKey: string, workspaceId: string, tabId: string) =>
  `${JSON.stringify([hostKey, workspaceId, tabId])}\u0000`;

/** The tab's read of the file as git sees it (a staged file deleted since reads afresh). */
export const readKey = (target: DiffTarget) =>
  `${tabPrefix(target.hostKey, target.workspaceId, diffTabId(target))}${target.git}`;

/** A diff tab that closed, or a preview another replaced: its reads go. */
export const forgetDiffRead = (hostKey: string, workspaceId: string, tabId: string) =>
  reads.forgetWhere((key) => key.startsWith(tabPrefix(hostKey, workspaceId, tabId)));

/** Tests only: forget every tab's read. */
export const forgetDiffReads = () => reads.clear();
