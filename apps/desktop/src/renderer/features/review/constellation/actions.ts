/**
 * What Review's worker action does (spec §7): Approve tells the Lead the user's verdict (the
 * Lead merges and accepts); Send to @worker sends the feedback back as a send-back; Accept
 * and merge myself accepts the claimed head the user read, which the Lead's Host merges.
 */
import {
  type Attempt,
  type ConstellationId,
  MessageTarget,
  ReviewAction,
  WorkerPlacement,
} from "@polaris/protocol";
import { PixelFailedIcon, showToast } from "@polaris/ui";
import { Option } from "effect";
import { createElement } from "react";
import type { Plain } from "../../../store/plain.ts";
import { type Done, sendUnsent } from "../../comments/data/actions.ts";
import { type ClaimPlace, type RefusalCopy } from "../../constellation/model/index.ts";
import { runReviewClaim } from "../../constellation/ui/claimActions.ts";
import { claimReviews } from "../../constellation/ui/claimReview.ts";
import { sendConstellation } from "../../sessions/constellationApi.ts";
import { sendBackReason } from "./model.ts";

export interface WorkerTarget {
  /** The Lead's Host, where the Constellation's commands go. */
  readonly leadHostKey: string;
  readonly constellationId: ConstellationId;
  readonly attempt: Plain<Attempt>;
}

const placeOf = (attempt: Plain<Attempt>, leadBranch: string | null): ClaimPlace => ({
  taskId: attempt.taskId,
  branch: attempt.branch,
  head: attempt.claim?.head ?? "",
  leadBranch,
});

/** A refused review in the user's words; Approve rides along when it would work instead. */
const toastRefusal = (title: string, copy: RefusalCopy, approve: (() => void) | null) => {
  const toast = {
    source: "starlight" as const,
    icon: createElement(PixelFailedIcon, { size: 16 }),
    title,
    message: copy.message,
  };

  if (copy.offerApprove && approve !== null)
    showToast({ ...toast, action: { label: "Approve", onAction: approve } });
  else showToast(toast);
};

/** Taken (true), refused and toasted, or not sent because this Attempt's review is in flight. */
const landedOrToasted = (
  result: Option.Option<RefusalCopy | null>,
  title: string,
  approve: (() => void) | null
) => {
  if (Option.isNone(result)) return false;

  if (result.value !== null) toastRefusal(title, result.value, approve);

  return result.value === null;
};

/**
 * Records the user's verdict (`approvedByUserAt`); the Attempt is accepted once the Lead merges
 * it. Goes through the Attempt's review store, so the row and the Claim card can't send too.
 */
export const approveClaim = async (target: WorkerTarget) => {
  const { leadHostKey, constellationId, attempt } = target;

  const result = await runReviewClaim(
    leadHostKey,
    {
      constellationId,
      attemptId: attempt.id,
      revision: attempt.revision,
      action: ReviewAction.cases.Approve.make({}),
    },
    placeOf(attempt, null)
  );

  return landedOrToasted(result, `Couldn't approve ${attempt.taskId}`, null);
};

const landed = (sent: boolean): Done =>
  sent ? { ok: true } : { ok: false, message: "It didn't reach the lead's host" };

/**
 * The Review feedback as a send-back to the same session; the drafts it sent clear once it lands.
 * A second one, from here or the Claim card, waits for the first to answer.
 */
export const sendToWorker = async (target: WorkerTarget, subjectKey: string) => {
  const { attempt } = target;

  const result = await claimReviews.submit(
    attempt.id,
    "send-back",
    attempt.claim?.head ?? "",
    async () => {
      const done = await sendUnsent(subjectKey, async (batch) => {
        const sent = await sendConstellation(
          target.leadHostKey,
          "constellation.review",
          {
            constellationId: target.constellationId,
            attemptId: attempt.id,
            revision: attempt.revision,
            action: ReviewAction.cases.SendBack.make({
              reason: sendBackReason(batch) ?? "Sent back from Review.",
              worker: WorkerPlacement.cases.Existing.make({ sessionId: attempt.sessionId }),
            }),
          },
          "Couldn't send it back"
        );

        return landed(sent);
      });

      // sendConstellation toasted a refusal already; the store keeps only that it failed.
      return done.ok ? null : { message: done.message, offerApprove: false };
    }
  );

  return Option.isSome(result) && result.value === null;
};

/** The Review feedback as a steer while the worker still works; journaled, so the Lead is told. */
export const steerWorker = async (target: WorkerTarget, subjectKey: string) => {
  const done = await sendUnsent(subjectKey, async (batch) => {
    const text = sendBackReason(batch);

    if (text === null) return { ok: false, message: "Nothing to send" };

    const sent = await sendConstellation(
      target.leadHostKey,
      "constellation.message",
      {
        constellationId: target.constellationId,
        target: MessageTarget.cases.Worker.make({ attemptId: target.attempt.id }),
        text,
      },
      "Couldn't send it"
    );

    return landed(sent);
  });

  return done.ok;
};

/** The Claim as the user read it in Review: Accept takes exactly this head. */
export interface SeenClaim {
  readonly head: string;
  readonly revision: number;
}

export interface AcceptPlace {
  /** The Lead's branch, when its checkout is known; the refusal names it. */
  readonly leadBranch: string | null;
  /** Runs when the user takes Approve from a refusal instead. */
  readonly onApprove: () => void;
}

/** Accepts the head the user read; the Lead's Host merges it into the Lead's branch first. */
export const acceptClaim = async (target: WorkerTarget, seen: SeenClaim, place: AcceptPlace) => {
  const { attempt } = target;
  const claim = attempt.claim;

  if (claim == null) return false;

  const result = await runReviewClaim(
    target.leadHostKey,
    {
      constellationId: target.constellationId,
      attemptId: attempt.id,
      revision: seen.revision,
      action: ReviewAction.cases.Accept.make({ mergedHead: seen.head, receipts: claim.receipts }),
    },
    { ...placeOf(attempt, place.leadBranch), head: seen.head }
  );

  return landedOrToasted(result, `Couldn't accept ${attempt.taskId}`, place.onApprove);
};
