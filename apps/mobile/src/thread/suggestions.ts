/**
 * Suggested chips above the composer (DESIGN.md, Mobile App, Composer): the
 * latest Turn's Suggested Reply, then actions the session's state already
 * implies. "Fix the critical finding" while a Critical finding is open;
 * "Open review" once the latest Turn finished.
 */
import type { RiskFinding, SessionState, TurnStatus } from "@polaris/protocol";
import { Match } from "effect";
import type { Route } from "../navigation/route.ts";
import type { OfferedReply } from "./suggestedReply.ts";

export type Suggestion =
  | { readonly kind: "reply"; readonly label: string }
  | { readonly kind: "fix"; readonly label: string; readonly finding: RiskFinding }
  | { readonly kind: "review"; readonly label: string };

export interface SuggestionContext {
  readonly state: SessionState;
  readonly lastTurn: TurnStatus | null;
  readonly findings: ReadonlyArray<RiskFinding>;
  readonly reply: OfferedReply | null;
}

/** The first open Critical finding, the one the thread shows inline. */
export const openCritical = (findings: ReadonlyArray<RiskFinding>): RiskFinding | null =>
  findings.find((f) => f.severity === "critical" && f.status === "open") ?? null;

export const suggestions = (ctx: SuggestionContext): ReadonlyArray<Suggestion> => {
  const critical = openCritical(ctx.findings);
  const finished = ctx.lastTurn === "completed" && ctx.state !== "working";

  return [
    ...(ctx.reply === null ? [] : [{ kind: "reply", label: ctx.reply.text } as const]),
    ...(critical === null
      ? []
      : [{ kind: "fix", label: "Fix the critical finding", finding: critical } as const]),
    ...(finished ? [{ kind: "review", label: "Open review" } as const] : []),
  ];
};

/** The header's Review button: there's an ended Turn to review, even while the next one runs. */
export const canReview = (turns: ReadonlyArray<TurnStatus>): boolean =>
  turns.some((status) => status !== "working");

/** What "Fix the critical finding" puts in the composer, for the user to send. */
export const fixPrompt = (finding: RiskFinding): string =>
  `Fix the critical finding "${finding.title}" at ${finding.path}:${finding.lines.start}.`;

/** What a chip does: open a screen, or fill the composer for the user to send. */
export type ChipAction =
  | { readonly kind: "open"; readonly route: Route }
  | { readonly kind: "fill"; readonly text: string };

/** "Open review" opens the session's Review at its latest ended Turn. */
export const chipAction = (chip: Suggestion, hostId: string, sessionId: string): ChipAction =>
  Match.value(chip).pipe(
    Match.discriminatorsExhaustive("kind")({
      review: (): ChipAction => ({
        kind: "open",
        route: { screen: "review", hostId, sessionId, turnId: null },
      }),
      fix: ({ finding }): ChipAction => ({ kind: "fill", text: fixPrompt(finding) }),
      reply: ({ label }): ChipAction => ({ kind: "fill", text: label }),
    })
  );
