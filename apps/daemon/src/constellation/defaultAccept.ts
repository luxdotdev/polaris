import type { Attempt } from "@polaris/protocol";

/**
 * Whether an Accept that names no head may take the current Claim's. A review revision is either
 * the Attempt's or the Constellation's; after a re-claim the same number can be an Attempt revision
 * of this Claim and a Constellation revision from before it, and only the head tells them apart.
 */
export const defaultAcceptRefusal = (attempt: Attempt, revision: number, graphRevision: number) => {
  const recorded = attempt.claimConstellationRevision ?? null;

  const replaced =
    attempt.state === "review" &&
    (attempt.previousClaimHead ?? null) !== null &&
    attempt.claimRevision !== null &&
    revision >= attempt.claimRevision &&
    revision <= attempt.revision &&
    recorded !== null &&
    revision < recorded;

  if (!replaced) return null;

  return {
    message: `Revision ${revision} doesn't say which Claim you reviewed: ${attempt.taskId}'s Claim was replaced (now ${attempt.claim?.head}, recorded at revision ${recorded}), and ${revision} is also a Constellation revision from before it`,
    fix: `Pass mergedHead ${attempt.claim?.head} to accept this Claim, or revision ${graphRevision} (the current Revision line) once you have reviewed it.`,
  };
};
