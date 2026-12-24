/**
 * The Risk Summary a Host already has for one Turn, read without starting a review. Summaries are
 * kept by commit, and agent sessions sharing a folder can end on the same one, so the answer
 * counts only when it is about this Turn.
 */
import { RiskSummaryRef, ReviewSubject, type RiskSummary, type Turn } from "@polaris/protocol";
import { Effect } from "effect";
import type { LiveHost } from "../runtime/hostConnection.ts";

/** What a lookup needs of a connection. */
export type SummaryHost = Pick<LiveHost, "capabilities" | "client">;

/** What a lookup needs of a Turn. */
export type SummarizedTurn = Pick<Turn, "id" | "sessionId" | "checkpointAfterCommit">;

const isAbout = (summary: RiskSummary, turn: SummarizedTurn) =>
  ReviewSubject.match(summary.subject, {
    PullRequest: () => false,
    SessionTurns: ({ sessionId, firstTurnId, lastTurnId }) =>
      sessionId === turn.sessionId && firstTurnId === turn.id && lastTurnId === turn.id,
  });

/** The commit a Turn's summary is kept by; `checkpointAfter` is only the ref that points at it. */
export const summaryCommit = (turn: SummarizedTurn | null): string | null =>
  turn?.checkpointAfterCommit ?? null;

/**
 * A Host with `review.turn-summary` finds the Turn's own summary behind newer ones at its commit; an
 * older one answers only the newest there, which may be about something else.
 */
const summaryRef = (
  capabilities: SummaryHost["capabilities"],
  repo: string,
  head: string,
  turn: SummarizedTurn
): RiskSummaryRef | null => {
  if (capabilities.includes("review.turn-summary"))
    return RiskSummaryRef.cases.OfTurn.make({
      repo,
      head,
      sessionId: turn.sessionId,
      turnId: turn.id,
    });

  return capabilities.includes("review.latest-summary")
    ? RiskSummaryRef.cases.LatestAt.make({ repo, head })
    : null;
};

/** Null too on a Host too old to look one up. */
export const turnSummary = (host: SummaryHost, repo: string | null, turn: SummarizedTurn) => {
  const head = summaryCommit(turn);

  const ref =
    repo === null || head === null ? null : summaryRef(host.capabilities, repo, head, turn);

  return ref === null
    ? Effect.succeed(null)
    : Effect.map(host.client["review.riskSummary"]({ ref }), (summary) =>
        summary !== null && isAbout(summary, turn) ? summary : null
      );
};

/** The Reviewer looked at it: the rules alone run after every Turn, which is not yet a review. */
export const isReviewed = (summary: RiskSummary): boolean =>
  summary.layers.agent.status !== "skipped";
