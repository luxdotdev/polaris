/**
 * Asks the Host for the Risk Summary it already has of a Turn, again on each new connection. A
 * failed read keeps what an earlier one held, so a reconnect never closes an open review (ENG-1680).
 */
import type { Turn } from "@polaris/protocol";
import { type Answered, answered, answerFor } from "@polaris/view-state";
import { Effect, Option } from "effect";
import { useEffect, useState } from "react";
import {
  isReviewed,
  type SummarizedTurn,
  summaryCommit,
  turnSummary,
} from "../../duo/turnSummary.ts";
import type { LiveHost } from "../../runtime/hostConnection.ts";
import type { SummaryRead } from "./reviewShown.ts";

/** What a read was for: a Turn's after-checkpoint in its Workspace. */
interface SummaryInput {
  readonly turnId: string;
  readonly repo: string;
  readonly head: string;
}

type Held = Answered<SummaryInput, SummaryRead> | null;

/** What the read needs of a connection. */
export type SummaryHost = Pick<LiveHost, "capabilities" | "client">;

/** None when the ask failed. */
const readSummary = (
  live: SummaryHost,
  repo: string,
  turn: SummarizedTurn
): Effect.Effect<Option.Option<SummaryRead>> =>
  live.capabilities.includes("review.latest-summary")
    ? turnSummary((ref) => live.client["review.riskSummary"]({ ref }), repo, turn).pipe(
        Effect.map((summary) =>
          summary !== null && isReviewed(summary) ? { summaryId: summary.id } : ("none" as const)
        ),
        Effect.option
      )
    : Effect.succeedSome("none");

/** A first read that fails counts as none: the user can still start the review, which says what broke. */
const heldAfter = (held: Held, input: SummaryInput, next: Option.Option<SummaryRead>): Held =>
  answered(
    input,
    Option.getOrElse(
      Option.orElse(next, () => answerFor(held, input)),
      () => "none" as const
    )
  );

export const useSummaryRead = (
  live: SummaryHost | null,
  repo: string | null,
  turn: Turn | null
): SummaryRead => {
  // Kept with the Turn it was for, so another Turn's summary never shows under this one.
  const [read, setRead] = useState<Held>(null);
  const turnId = turn?.id ?? null;
  const sessionId = turn?.sessionId ?? null;
  const head = summaryCommit(turn);

  useEffect(() => {
    if (live === null || turnId === null || sessionId === null || repo === null || head === null)
      return;
    const asked = { id: turnId, sessionId, checkpointAfterCommit: head };
    let current = true;

    void Effect.runPromise(readSummary(live, repo, asked)).then((next) => {
      if (current) setRead((held) => heldAfter(held, { turnId, repo, head }, next));
    });

    return () => {
      current = false;
    };
  }, [live, turnId, sessionId, repo, head]);

  return turnId === null || repo === null || head === null
    ? "pending"
    : Option.getOrElse(answerFor(read, { turnId, repo, head }), () => "pending");
};
