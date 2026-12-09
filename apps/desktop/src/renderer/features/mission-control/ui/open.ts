/** Carrying out a row: go to it, or with ⌘↵ open a session in Review. */
import type { WorkspaceId } from "@polaris/protocol";
import type { DeepLink } from "../../../../shared/deepLink.ts";
import type { ShellActions } from "../../../routes/navigation.ts";
import { openSessionReview } from "../../../routes/review.ts";
import { hostKeyOf } from "../../../store/store.ts";
import type { HostView } from "../../../../shared/api.ts";
import type { MissionItem, PlaceItem } from "../model/types.ts";
import { PLACES, type PlaceTarget, placeById } from "../places/index.ts";
import { HOST_PLACE, WORKSPACE_PLACE } from "./items.ts";

export type OpenActions = Pick<
  ShellActions,
  | "selectSession"
  | "selectWorkspace"
  | "selectHost"
  | "setMode"
  | "openSettings"
  | "setPaletteOpen"
  | "startNewSession"
>;

export interface OpenContext {
  readonly actions: OpenActions;
  readonly hosts: ReadonlyArray<HostView>;
}

const openLink = (link: DeepLink, { actions, hosts }: OpenContext) => {
  if (link.target === "docs") return;
  const hostKey = hostKeyOf(hosts, link.hostId);

  if (hostKey === null) return;

  if (link.target === "session") actions.selectSession({ hostKey, sessionId: link.sessionId });
  else actions.selectWorkspace({ hostKey, workspaceId: link.workspaceId });
};

const openTarget = (target: PlaceTarget, context: OpenContext) => {
  const { actions } = context;

  if (target.kind === "view") actions.setMode(target.view);
  else if (target.kind === "settings") actions.openSettings(target.section);
  else if (target.kind === "review-tab") actions.setMode("review");
  else openLink(target.link, context);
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
      actions.setPaletteOpen(true);

      return;
    case "dead-end":
      if (item.action === "new-session") actions.startNewSession();
  }
};
