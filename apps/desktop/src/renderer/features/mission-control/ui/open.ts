/** Carrying out a row: go to it, or with ⌘↵ open a session in Review. */
import type { ScheduleId, SessionId, TurnId, WorkspaceId } from "@polaris/protocol";
import type { CommandRegistry } from "../../../routes/commands.ts";
import type { ShellActions } from "../../../routes/navigation.ts";
import { openPull, openSessionReview, reviewRoute } from "../../../routes/review.ts";
import { recentKey } from "../../../routes/selection.ts";
import type { HostView } from "../../../../shared/api.ts";
import type { MissionItem, PlaceItem, WorktreeItem } from "../model/types.ts";
import { PLACES, type PlaceTarget, placeById } from "../places/index.ts";
import type { ReviewTarget } from "../places/review.ts";
import { revealInReview, subjectKey, updateSurface } from "../../review/surface.ts";
import { requestTurn } from "../../session/revealTurn.ts";
import { setEditing } from "../../schedule/index.ts";
import { HOST_PLACE, SCHEDULE_PLACE, workspaceOf } from "./items.ts";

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

  const workspaceId = workspaceOf(item);

  if (item.hostKey !== null && workspaceId !== null) {
    actions.selectWorkspace({ hostKey: item.hostKey, workspaceId });

    return;
  }

  if (item.hostKey !== null && openSchedule(item.hostKey, item.placeId, context)) return;

  const place = placeById(PLACES, item.placeId);

  if (place !== null) openTarget(place.target, context);
};

/** Line 0 reveals the file itself: a deleted or only renamed file has no line 1 to scroll to. */
const WHOLE_FILE = 0;

/** Review itself: a pull request, or the open Review's file or finding brought into view. */
const openReviewTarget = (target: ReviewTarget, { actions }: OpenContext) => {
  if (target.kind === "pull") {
    openPull(actions, target.pull);

    return;
  }

  const key = subjectKey(target.subject);

  reviewRoute.setState({ subject: target.subject });
  actions.setMode("review");

  if (target.kind === "file") {
    revealInReview(key, { path: target.path, line: WHOLE_FILE, side: "new" });

    return;
  }

  updateSurface(key, { selectedFinding: target.findingId });
  revealInReview(key, { path: target.path, line: target.end, side: target.side });
};

interface TurnPlace {
  readonly hostKey: string;
  readonly sessionId: SessionId;
  readonly turnId: TurnId;
}

/** The session selected, and Review on one of its Turns. */
const openTurnReview = ({ hostKey, sessionId, turnId }: TurnPlace, { actions }: OpenContext) => {
  actions.selectSession({ hostKey, sessionId });
  openSessionReview(actions, hostKey, sessionId, turnId);
};

const openWorktree = (item: WorktreeItem, review: boolean, { actions }: OpenContext) => {
  const { hostKey, sessionId, workspaceId } = item;

  if (sessionId === null) {
    actions.selectWorkspace({ hostKey, workspaceId });

    return;
  }

  actions.selectSession({ hostKey, sessionId });

  if (review) openSessionReview(actions, hostKey, sessionId);
};

/** What Recent keeps for a row: one listed only inside a session or Workspace counts as that. */
export const recentIdOf = (item: MissionItem): string => {
  switch (item.kind) {
    case "turn":
    case "changed-file":
      return recentKey("session", item.hostKey, item.sessionId);
    case "worktree":
      return item.sessionId === null
        ? recentKey("workspace", item.hostKey, item.workspaceId)
        : recentKey("session", item.hostKey, item.sessionId);
    default:
      return item.id;
  }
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
    case "review":
      openReviewTarget(item.target, context);

      return;
    case "worktree":
      openWorktree(item, review, context);

      return;
    case "turn": {
      const { hostKey, sessionId, turnId } = item;

      if (review) {
        openTurnReview(item, context);

        return;
      }

      requestTurn({ hostKey, sessionId, turnId });
      actions.selectSession({ hostKey, sessionId });

      return;
    }

    case "changed-file": {
      const { hostKey, sessionId, turnId, path } = item;
      const place = { path, line: WHOLE_FILE, side: "new", turnId } as const;

      openTurnReview(item, context);
      revealInReview(subjectKey({ kind: "session", hostKey, sessionId }), place);

      return;
    }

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
