import type { Claim } from "@polaris/protocol";

const claimCommitIsMetadata = (commit: string, head: string) =>
  commit === head || /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit);

export const hasClaimText = (claim: Claim) =>
  claim.summary.trim() !== "" ||
  claim.commits.some((commit) => !claimCommitIsMetadata(commit, claim.head)) ||
  claim.receipts.length > 0 ||
  claim.questions.length > 0 ||
  claim.outsideArea.length > 0 ||
  [...claim.notDone, ...claim.followups, ...claim.decisions].some((text) => text.trim() !== "");

export const claimCommitIds = (claim: Claim) =>
  claim.commits.filter((commit) => claimCommitIsMetadata(commit, claim.head));
