/**
 * What the Output's Review tab shows (ENG-1680): the session's latest ended Turn's review when the
 * Host already has its Risk Summary, else a button that starts one, since the pane never does
 * (DESIGN.md, iPhone Duo). Pure.
 */
import type { ConnectionState, RiskSummaryId } from "@polaris/protocol";
import { Data } from "effect";
import { awayLabel } from "../../home/model/away.ts";

/** The Host's answer about a Turn's Risk Summary: not in yet, none, or the one it holds. */
export type SummaryRead = "pending" | "none" | { readonly summaryId: RiskSummaryId };

export type ReviewShown = Data.TaggedEnum<{
  /** The thread, or the Host's answer about its Risk Summary, is on its way. */
  Connecting: Record<never, never>;
  /** The Host is away and nothing of the review was read: "vega-studio offline". */
  Away: { readonly line: string };
  /** No Turn has ended yet, so there is nothing to review. */
  NoTurn: Record<never, never>;
  /** The Turn has no Risk Summary yet; the user may start its review. */
  Unreviewed: { readonly turnId: string };
  /** The review; `summaryId` null when the user started it here. */
  Review: { readonly turnId: string; readonly summaryId: RiskSummaryId | null };
}>;

export const ReviewShown = Data.taggedEnum<ReviewShown>();

export interface ReviewShownInput {
  /** The thread's fold has arrived. */
  readonly folded: boolean;
  /** The latest Turn that ended; null when none has. */
  readonly turnId: string | null;
  readonly read: SummaryRead;
  /** The Turn whose review the user started from this pane. */
  readonly started: string | null;
  readonly connection: ConnectionState;
  readonly hostName: string | null;
}

export const reviewShownOf = (input: ReviewShownInput): ReviewShown => {
  const { turnId, read } = input;

  // An open review stays through a drop: it says so itself, over what it last had.
  if (turnId !== null && input.started === turnId)
    return ReviewShown.Review({ turnId, summaryId: null });

  if (turnId !== null && read !== "pending" && read !== "none")
    return ReviewShown.Review({ turnId, summaryId: read.summaryId });

  const line = awayLabel(input.connection, input.hostName);

  if (input.folded && turnId === null) return ReviewShown.NoTurn();

  if (line !== null) return ReviewShown.Away({ line });

  return !input.folded || turnId === null || read === "pending"
    ? ReviewShown.Connecting()
    : ReviewShown.Unreviewed({ turnId });
};
