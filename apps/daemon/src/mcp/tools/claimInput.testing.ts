import type { Claim } from "@polaris/protocol";
import { Predicate } from "effect";

/** A Claim as the `claim` tool takes it: its fields at the top level, receipts flattened. */
export const claimInputOf = (claim: Claim) => ({
  branch: claim.branch,
  head: claim.head,
  commits: claim.commits,
  notDone: claim.notDone,
  followups: claim.followups,
  questions: claim.questions,
  outsideArea: claim.outsideArea,
  decisions: claim.decisions,
  summary: claim.summary,
  receipts: claim.receipts.map((receipt) =>
    Predicate.isTagged(receipt, "Verified")
      ? {
          label: receipt.label,
          hostId: receipt.item.hostId,
          sessionId: receipt.item.sessionId,
          turnId: receipt.item.turnId,
          itemId: receipt.item.itemId,
        }
      : { label: receipt.label, text: receipt.text }
  ),
});
