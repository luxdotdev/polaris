/** Where ⌘P and ⌘⇧F search: the place the user is looking at. */
import type { WorkspaceId } from "@polaris/protocol";
import { Stage, stageOf } from "../../routes/stage.ts";
import { useApp, useSelection } from "../../shell/hooks.ts";
import { useReviewPlace } from "../editor-links/index.ts";

export interface Scope {
  readonly hostKey: string;
  readonly workspaceId: WorkspaceId;
  readonly root: string;
  readonly name: string;
}

const folderName = (path: string) => path.slice(path.replace(/\/+$/, "").lastIndexOf("/") + 1);

/**
 * Where ⌘P searches: in Review, the open subject's Review Checkout (or session cwd); in
 * Orchestrate, the selected session's cwd; otherwise the selected Workspace's folder.
 */
export const useFinderScope = (): Scope | null => {
  const selection = useSelection();
  const { hostKey, workspaceId } = selection;
  const stage = stageOf(selection);
  const review = useReviewPlace();
  const model = useApp((s) => (hostKey === null ? undefined : s.hostModels[hostKey]));
  const workspace = workspaceId === null ? undefined : model?.workspaces.get(workspaceId);

  const reviewWorkspace = review?.workspaceId ?? null;

  if (
    Stage.$is("Review")(stage) &&
    review !== null &&
    review.root !== null &&
    reviewWorkspace !== null
  )
    return {
      hostKey: review.hostKey,
      workspaceId: reviewWorkspace,
      root: review.root,
      name: folderName(review.root),
    };

  if (hostKey === null || workspace === undefined) return null;

  // Only your own session on stage: not under Settings, a page, or another person's session.
  const session = Stage.$is("Session")(stage)
    ? model?.sessions.get(stage.sessionId)?.session
    : undefined;

  const root = session === undefined ? workspace.path : session.cwd;

  return { hostKey, workspaceId: workspace.id, root, name: workspace.name };
};
