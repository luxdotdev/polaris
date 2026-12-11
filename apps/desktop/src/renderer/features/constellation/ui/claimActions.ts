/**
 * Claim review from the tab: Approve (the Lead merges and accepts), and refusals worded by
 * `claimRefusal` rather than the Daemon's agent-facing fix (DESIGN.md, Reviewing a Claim).
 */
import { ReviewAction } from "@polaris/protocol";
import { PixelCheckIcon, PixelFailedIcon, showToast } from "@polaris/ui";
import { Match, Option } from "effect";
import { createElement } from "react";
import { type ReviewInput, sendReview } from "../client.ts";
import {
  type AttemptData,
  type ClaimPlace,
  claimRefusal,
  type ConstellationRecord,
  type RefusalCopy,
} from "../model/index.ts";
import type { ReviewMode } from "../state.ts";
import { claimReviews } from "./claimReview.ts";

export const placeOf = (attempt: AttemptData, leadBranch: string | null): ClaimPlace => ({
  taskId: attempt.taskId,
  branch: attempt.branch,
  head: attempt.claim?.head ?? "",
  leadBranch,
});

const kindOf = (action: ReviewInput["action"]): ReviewMode | null =>
  Match.value(action).pipe(
    Match.tag("Approve", () => "approve" as const),
    Match.tag("Accept", () => "accept" as const),
    Match.tag("SendBack", () => "send-back" as const),
    Match.orElse(() => null)
  );

/**
 * Sends a review through the per-Attempt review machine so double clicks are ignored while in
 * flight. `None` when ignored or forgotten; `Some(null)` when taken; `Some(copy)` when refused.
 */
export const runReviewClaim = async (
  hostKey: string,
  input: ReviewInput,
  place: ClaimPlace
): Promise<Option.Option<RefusalCopy | null>> => {
  const send = async () => {
    const outcome = await sendReview(hostKey, input);

    return outcome.ok ? null : claimRefusal(outcome, place);
  };

  const kind = kindOf(input.action);

  if (kind === null) return Option.some(await send());

  return claimReviews.submit(input.attemptId, kind, place.head, send);
};

/** Sends a review; null when the Daemon took it, else the refusal in the user's words. */
export const reviewClaim = async (
  hostKey: string,
  input: ReviewInput,
  place: ClaimPlace
): Promise<RefusalCopy | null> => {
  const result = await runReviewClaim(hostKey, input, place);

  return Option.getOrNull(result);
};

export const toastRefusal = (title: string, copy: RefusalCopy) =>
  showToast({
    source: "starlight",
    icon: createElement(PixelFailedIcon, { size: 16 }),
    title,
    message: copy.message,
  });

/** Records the user's verdict; a digest tells the Lead to merge and accept. */
export const approveClaim = async (
  hostKey: string,
  record: ConstellationRecord,
  attempt: AttemptData,
  place: ClaimPlace
) => {
  const result = await runReviewClaim(
    hostKey,
    {
      constellationId: record.constellation.id,
      attemptId: attempt.id,
      revision: attempt.revision,
      action: ReviewAction.cases.Approve.make({}),
    },
    place
  );

  if (Option.isNone(result)) return false;
  const refused = result.value;

  if (refused === null)
    showToast({
      source: "starlight",
      icon: createElement(PixelCheckIcon, { size: 16 }),
      title: `Approved ${attempt.taskId}`,
      message: "The lead merges and accepts it",
    });
  else toastRefusal(`Couldn't approve ${attempt.taskId}`, refused);

  return refused === null;
};
