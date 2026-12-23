/** Carrying out a row: go to it, or with ⌘↵ open a session in Review. */
import type { ScheduleId, WorkspaceId } from "@polaris/protocol";
import type { CommandRegistry } from "../../../routes/commands.ts";
import type { ShellActions } from "../../../routes/navigation.ts";
import { openSessionReview } from "../../../routes/review.ts";
import type { HostView } from "../../../../shared/api.ts";
import type { MissionItem, PlaceItem } from "../model/types.ts";
import { PLACES, type PlaceTarget, placeById } from "../places/index.ts";
import { setEditing } from "../../schedule/index.ts";
import { HOST_PLACE, SCHEDULE_PLACE, WORKSPACE_PLACE } from "./items.ts";

export type OpenActions = Pick<
  ShellActions,
  | "selectSession"
  | "selectWorkspace"
  | "selectHost"
  | "setMode"
  | "openSettings"
  | "setPaletteOpen"
  | "startNewSession"
  | "openSchedules"
>;

export interface OpenContext {
  readonly actions: OpenActions;
  readonly commands?: Pick<CommandRegistry, "runAny">;
  readonly hosts: ReadonlyArray<HostView>;
}

const openTarget = (target: PlaceTarget, context: OpenContext) => {
  const { actions } = context;

  if (target.kind === "view") actions.setMode(target.view);
  else if (target.kind === "settings") actions.openSettings(target.section);
  else if (target.kind === "review-tab") actions.setMode("review");
  // A deep-link place carries no ids and is never listed; `routes/deepLink.ts` opens OS links.
};

/** A Schedule's row: its page, with it loaded for editing; false for any other place. */
const openSchedule = (hostKey: string, placeId: string, context: OpenContext) => {
  const [kind, workspaceId, scheduleId] = placeId.split(":");

  if (kind !== SCHEDULE_PLACE || workspaceId === undefined || scheduleId === undefined)
    return false;
  // SAFETY: items.ts writes the Schedule's Workspace id and its own id after the prefix.
  setEditing(hostKey, workspaceId, scheduleId as ScheduleId);
  // SAFETY: as above.
  context.actions.openSchedules(hostKey, workspaceId as WorkspaceId);

  return true;
};

const openPlace = (item: PlaceItem, context: OpenContext) => {
  const { actions } = context;

  if (item.hostKey !== null && item.placeId === HOST_PLACE) {
    actions.selectHost(item.hostKey);

    return;
  }

  const workspace = `${WORKSPACE_PLACE}:`;

  if (item.hostKey !== null && item.placeId.startsWith(workspace)) {
    // SAFETY: items.ts writes the Workspace's own id after the prefix.
    const workspaceId = item.placeId.slice(workspace.length) as WorkspaceId;

    actions.selectWorkspace({ hostKey: item.hostKey, workspaceId });

    return;
  }

  if (item.hostKey !== null && openSchedule(item.hostKey, item.placeId, context)) return;

  const place = placeById(PLACES, item.placeId);

  if (place !== null) openTarget(place.target, context);
};

/** Closes nothing itself: the caller closes Mission Control first. */
export const openItem = (item: MissionItem, review: boolean, context: OpenContext) => {
  const { actions } = context;

  switch (item.kind) {
    case "session":
    case "lead": {
      const target = { hostKey: item.hostKey, sessionId: item.sessionId };

      actions.selectSession(target);

      if (review) openSessionReview(actions, item.hostKey, item.sessionId);

      return;
    }

    case "place":
      openPlace(item, context);

      return;
    case "action":
      if (item.action === "web.signOut") context.commands?.runAny(item.action);
      else actions.setPaletteOpen(true, item.query);

      return;
    case "dead-end":
      if (item.action === "new-session") actions.startNewSession();

      return;
    case "desktop-only":
  }
};
