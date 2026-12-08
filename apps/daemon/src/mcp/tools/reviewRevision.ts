import { Effect } from "effect";
import type { resolvers } from "./resolve.ts";
import { rejection } from "./shared.ts";
import type { Attempt } from "@polaris/protocol";

/** A bare revision can be from another Attempt, or from the graph before an amendment. */
const ambiguousReview = (
  attempt: Attempt,
  revision: number,
  graphRevision: number,
  { alias, predecessorClaim }: { readonly alias: boolean; readonly predecessorClaim: boolean }
) => {
  if (revision > attempt.revision || revision < (attempt.claimRevision ?? 0)) return null;

  const replaced =
    attempt.previousClaimHead != null && revision < (attempt.claimConstellationRevision ?? 0);

  if (!replaced && !(alias && predecessorClaim)) return null;

  return {
    message: `Revision ${revision} doesn't identify which Claim you reviewed for ${attempt.taskId}. The current Claim is on Attempt ${attempt.id} at ${attempt.claim?.head}.`,
    fix: `Read the current Claim with status, then retry with revision ${graphRevision} (the current Revision line).`,
  };
};

export type ReviewSnapshot = NonNullable<
  Effect.Success<ReturnType<ReturnType<typeof resolvers>["attemptRecord"]>>
>;

/** Pin a review to the resolved Attempt and its observed Claim, not just its Git head. */
export const reviewRevision = (
  snapshot: ReviewSnapshot | undefined,
  reference: string,
  revision: number
) => {
  if (snapshot === undefined) return Effect.succeed(revision);
  const { attempt } = snapshot;

  if (attempt.state !== "review" || attempt.claimRevision == null) return Effect.succeed(revision);

  const ambiguity = ambiguousReview(attempt, revision, snapshot.graphRevision, {
    alias: reference !== attempt.id,
    predecessorClaim: snapshot.predecessorClaim,
  });

  if (ambiguity !== null)
    return Effect.fail(rejection("E-REVISION", ambiguity.message, ambiguity.fix));

  const recorded = attempt.claimConstellationRevision;

  const sawClaim =
    revision <= attempt.revision
      ? revision >= attempt.claimRevision
      : recorded != null && revision >= recorded && revision <= snapshot.graphRevision;

  // The decider checks this Attempt revision again; a Claim submitted after the read advances it.
  return Effect.succeed(sawClaim ? attempt.revision : revision);
};
