/**
 * What the risk panel shows (ADR 0145, 09-8): one decider read by the Risk Summary card and its
 * foot, so the header, the daemon note, the conversation and the composer can't disagree.
 */
import { Data, Match } from "effect";
import type { RiskState } from "../data/riskStore.ts";
import type { Summary } from "../model/summary.ts";

/** Why there is no summary to run yet. */
export type WaitCause = "turn" | "checkout" | "fetch" | "github";

export interface RiskPanelInput {
  readonly state: RiskState;
  /** The Host can run Risk Summaries (`review.risk-summary`). */
  readonly capable: boolean;
  readonly wait: WaitCause;
  /** The user opened the conversation (`setChatting`). */
  readonly chatting: boolean;
  /** The shown summary has questions asked of its Reviewer. */
  readonly asked: boolean;
}

export type RiskPanel = Data.TaggedEnum<{
  /** The Host's daemon is too old to run one: said once, with nothing that can't happen. */
  Outdated: Record<never, never>;
  Waiting: { readonly cause: WaitCause };
  Starting: Record<never, never>;
  Failed: { readonly message: string };
  Findings: { readonly hostKey: string; readonly summary: Summary };
  Chatting: { readonly hostKey: string; readonly summary: Summary };
}>;

export const RiskPanel = Data.taggedEnum<RiskPanel>();

export const riskPanelOf = ({ state, capable, wait, chatting, asked }: RiskPanelInput): RiskPanel =>
  Match.value(state).pipe(
    Match.discriminatorsExhaustive("kind")({
      ready: ({ hostKey, summary }) =>
        chatting && asked
          ? RiskPanel.Chatting({ hostKey, summary })
          : RiskPanel.Findings({ hostKey, summary }),
      failed: ({ message }) => (capable ? RiskPanel.Failed({ message }) : RiskPanel.Outdated()),
      starting: () => (capable ? RiskPanel.Starting() : RiskPanel.Outdated()),
      waiting: () => (capable ? RiskPanel.Waiting({ cause: wait }) : RiskPanel.Outdated()),
    })
  );

/** Why a subject has no request yet, from what its Review knows. */
export const waitCauseOf = (
  subject: "pull" | "session",
  checkout: { readonly head: string | null } | null
): WaitCause => {
  if (subject === "session") return "turn";

  if (checkout === null) return "checkout";

  return checkout.head === null ? "fetch" : "github";
};

export const waitCaption = (cause: WaitCause): string =>
  Match.value(cause).pipe(
    Match.when("turn", () => "Runs once a turn finishes"),
    Match.when("checkout", () => "Runs once the change is checked out"),
    Match.when("fetch", () => "Runs once the change is fetched"),
    Match.when("github", () => "Runs once GitHub answers"),
    Match.exhaustive
  );
