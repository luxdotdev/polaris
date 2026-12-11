/**
 * Which Schedule the New schedule page has loaded for editing, per Workspace on a Host. A
 * sidebar row's rule or a Mission Control row sets it; Save, Esc or a new Schedule clears it.
 */
import type { ScheduleId, WorkspaceId } from "@polaris/protocol";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";

interface EditingState {
  readonly byWorkspace: Readonly<Record<string, ScheduleId | null>>;
}

export const editingStore = createStore<EditingState>(() => ({ byWorkspace: {} }));

const key = (hostKey: string, workspaceId: string) => `${hostKey}\u0000${workspaceId}`;

export const setEditing = (hostKey: string, workspaceId: string, id: ScheduleId | null) =>
  editingStore.setState((s) => ({
    byWorkspace: { ...s.byWorkspace, [key(hostKey, workspaceId)]: id },
  }));

export const useEditing = (hostKey: string, workspaceId: string): ScheduleId | null =>
  useStore(editingStore, (s) => s.byWorkspace[key(hostKey, workspaceId)] ?? null);

/** Opens the New schedule page with a Schedule loaded, from ids a banner or deep link carries. */
export const openScheduleById = (
  actions: { readonly openSchedules: (hostKey: string, workspaceId: WorkspaceId) => void },
  target: { readonly hostKey: string; readonly workspaceId: string; readonly scheduleId: string }
) => {
  // SAFETY: the ids come back from a summary this renderer published from its own Schedules.
  const workspaceId = target.workspaceId as WorkspaceId;

  // SAFETY: as above.
  setEditing(target.hostKey, workspaceId, target.scheduleId as ScheduleId);
  actions.openSchedules(target.hostKey, workspaceId);
};
