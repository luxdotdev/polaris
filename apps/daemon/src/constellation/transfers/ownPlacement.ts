import { type Attempt, type ConstellationId, WorktreeRequest } from "@polaris/protocol";
import { Schema } from "effect";
import { samePath } from "../../git/WorktreeTracker.ts";
import type { decodePlacement } from "./storage.ts";

type Placement = ReturnType<typeof decodePlacement>;

const decodeRequest = Schema.decodeUnknownSync(Schema.fromJsonString(WorktreeRequest));

/** The Constellation and Task `placement` was made for; decodes its request, so read it once. */
export const placementOwner = (placement: Placement) => {
  const { constellationId, task } = decodeRequest(placement.request);

  return { constellationId, taskId: task.id };
};

/**
 * Whether `placement` was made for `attempt` of Constellation `graphId` (V-3): the request's
 * Constellation and Task, the path and the branch all match, never the path alone.
 */
export const placedFor = (
  placement: Placement,
  graphId: ConstellationId,
  attempt: Attempt,
  owner = placementOwner(placement)
) =>
  owner.constellationId === graphId &&
  owner.taskId === attempt.taskId &&
  placement.prepared.branch === attempt.branch &&
  samePath(placement.prepared.worktree, attempt.worktree);
