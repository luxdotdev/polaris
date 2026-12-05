/** The thread's controller state and its Workspace, as React reads them. */
import type { Workspace, WorkspaceId } from "@polaris/protocol";
import { useEffect, useState, useSyncExternalStore } from "react";
import type { ThreadController } from "./controller.ts";

const noSubscribe = () => () => {};

export const useThreadState = (controller: ThreadController | null) =>
  useSyncExternalStore(controller?.subscribe ?? noSubscribe, () => controller?.get() ?? null);

/** Hosts the Workspace's name once the Host's Snapshot has it. */
export const useWorkspace = (
  controller: ThreadController | null,
  workspaceId: WorkspaceId | null
) => {
  const [workspace, setWorkspace] = useState<Workspace | null>(null);

  useEffect(() => {
    if (controller === null || workspaceId === null) return;
    let gone = false;
    void controller.workspace(workspaceId).then((found) => {
      if (!gone) setWorkspace(found);
    });

    return () => {
      gone = true;
    };
  }, [controller, workspaceId]);

  return workspace;
};
