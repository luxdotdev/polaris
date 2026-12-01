/** The Reviewer's sandbox runs allowed commands; escaped permission requests are declined. */
import { ApprovalDecision, type HarnessKind } from "@polaris/protocol";
import { Effect, Layer } from "effect";
import { ApprovalPolicy, type PolicyRequest } from "../services.ts";
import { type ClaudeSandbox, probeClaudeSandbox } from "../harness/claude/sandbox.ts";
import { ReviewerSessions } from "./sessions.ts";

/**
 * What the Reviewer may run on this Host: `checks` (git, tests, lint in a sandbox
 * with no network), `git` (read-only git only) or `none` (no shell: it only reads files).
 */
export type ReviewerShell = "checks" | "git" | "none";

/**
 * Codex's read-only sandbox has no network. Claude Code's needs Seatbelt or
 * bubblewrap and socat; without it the Claude driver gives the Reviewer no shell.
 */
export const reviewerShell = (
  harness: HarnessKind,
  claudeSandbox: () => ClaudeSandbox = probeClaudeSandbox
): ReviewerShell => {
  if (harness === "codex") return "checks";

  // No other Harness has a sandbox: OpenCode and the ACP agents refuse the Reviewer (ADR 0055).
  if (harness !== "claude") return "none";

  return claudeSandbox().available ? "checks" : "none";
};

/** Requests that escape the Harness's no-prompt policy are always declined. */
export const reviewerDecision = (_request: PolicyRequest): ApprovalDecision =>
  ApprovalDecision.cases.Deny.make({
    reason: "The Reviewer never requests permission. Run the command inside the read-only sandbox.",
  });

/** `ApprovalPolicy` for the Engine: the Reviewer's sessions get the read-only policy, others ask the user. */
export const ReviewerPolicyLive = Layer.effect(
  ApprovalPolicy,
  Effect.gen(function* () {
    const sessions = yield* ReviewerSessions;

    return ApprovalPolicy.of({
      decide: (request) =>
        Effect.sync(() => (sessions.has(request.sessionId) ? reviewerDecision(request) : null)),
      readOnly: (sessionId) => sessions.has(sessionId),
    });
  })
);
