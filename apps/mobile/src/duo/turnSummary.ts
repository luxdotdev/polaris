/**
 * The Risk Summary a Host already has for one Turn, read without starting a review. Summaries are
 * kept by commit, and agent sessions sharing a folder can end on the same one, so the answer
 * counts only when it is about this Turn.
 */
import { RiskSummaryRef, ReviewSubject, type RiskSummary, type Turn } from "@polaris/protocol";
import { Effect } from "effect";

export type AskSummary<E, R> = (ref: RiskSummaryRef) => Effect.Effect<RiskSummary | null, E, R>;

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

export const turnSummary = <E, R>(
  ask: AskSummary<E, R>,
  repo: string | null,
  turn: SummarizedTurn
): Effect.Effect<RiskSummary | null, E, R> => {
  const head = summaryCommit(turn);

  return repo === null || head === null
    ? Effect.succeed(null)
    : Effect.map(ask(RiskSummaryRef.cases.LatestAt.make({ repo, head })), (summary) =>
        summary !== null && isAbout(summary, turn) ? summary : null
      );
};

/** The Reviewer looked at it: the rules alone run after every Turn, which is not yet a review. */
export const isReviewed = (summary: RiskSummary): boolean =>
  summary.layers.agent.status !== "skipped";
