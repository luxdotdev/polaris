import {
  type Attempt,
  type ConstellationCommand,
  ConstellationTransferError,
  type RemoteWorkerAssignment,
} from "@polaris/protocol";
import { Effect, Predicate } from "effect";
import type { EventStore } from "../../store/EventStore.ts";
import type { ConstellationWorktrees } from "../worktrees.ts";
import { gitOperation, transferError } from "../worktrees.ts";
import { constellationRef } from "../../git/constellationBundles.ts";
import { gitText, resolveCommit } from "../../git/git.ts";
import { workerClaimChecks } from "../claimDraft.ts";
import type { TransferStorage } from "./storage.ts";

export const collectClaimFacts = Effect.fnUntraced(function* (
  assignment: RemoteWorkerAssignment,
  attempt: Attempt,
  command: Extract<ConstellationCommand, { _tag: "WorkerClaim" }>,
  services: {
    store: EventStore["Service"];
    storage: TransferStorage["Service"];
    worktrees: ConstellationWorktrees["Service"];
  }
) {
  if (attempt.state !== "working" && attempt.state !== "review")
    return yield* transferError("E-SETTLED", "This Attempt cannot claim in its current state");

  if (attempt.state === "review" && command.claim.head === attempt.claim?.head)
    return yield* transferError(
      "E-CLAIM-UNCHANGED",
      "The current branch head is already in review"
    );
  const claimProbe = yield* services.worktrees.probeClaim(attempt);

  if (claimProbe.dirtyPaths.length > 0)
    return yield* transferError(
      "E-CLAIM-DIRTY",
      "Commit the worker's uncommitted changes before claiming"
    );

  if (claimProbe.head !== command.claim.head || claimProbe.branch !== command.claim.branch)
    return yield* transferError(
      "E-CLAIM-HEAD",
      `The Claim names ${command.claim.branch} at ${command.claim.head}; ${claimProbe.branch} is at ${claimProbe.head}`
    );

  const pending = (yield* services.storage.packets).some(
    (p) => p.entry.attemptId === attempt.id && Predicate.isTagged(p.entry.command, "WorkerClaim")
  );

  if (
    pending ||
    (attempt.state === "working" && (yield* services.storage.claimedAttempts).has(attempt.id))
  )
    return yield* transferError("E-CLAIM-QUEUED", "This Attempt already has a durable Claim");

  const recordedChecks = yield* workerClaimChecks(
    services.store,
    attempt,
    command.claim.receipts,
    command.claim.head
  ).pipe(
    Effect.mapError((error) => {
      const issue = error.findings[0];

      return new ConstellationTransferError({
        code: issue?.code ?? "E-RECEIPT-UNKNOWN",
        message: issue?.message ?? "The Claim receipt could not be verified",
        fix: issue?.fix ?? "Report it as { label, text }.",
        retryable: issue?.code === "E-STORE",
      });
    })
  );

  yield* gitOperation(async () => {
    const ref = constellationRef(assignment.graph.id, attempt.id);
    const head = await resolveCommit(attempt.worktree, ref);
    await gitText(attempt.worktree, ["update-ref", ref, command.claim.head, head ?? ""]);
  });

  return { claimProbe, recordedChecks };
});
