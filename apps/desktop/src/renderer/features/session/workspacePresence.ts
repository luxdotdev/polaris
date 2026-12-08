import { pathWithin } from "../../../shared/hostPath.ts";
import type { AppState } from "../../store/store.ts";

/** Reads under a registered Workspace pause when its Host marks the root missing. */
export const workspacePathMissing = (state: AppState, hostKey: string, path: string) => {
  const workspaces = state.hostModels[hostKey]?.workspaces;

  for (const workspace of workspaces?.values() ?? []) {
    if (workspace.missing && pathWithin(path, workspace.path) !== null) return true;
  }

  return false;
};
