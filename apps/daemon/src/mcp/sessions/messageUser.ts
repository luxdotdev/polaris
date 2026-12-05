/**
 * The Navigator's `message_user` (ADR 0124). `update` is shown by its own tool call item and
 * notifies no one; `decision` opens a question in Needs You and returns the user's answer.
 */
import {
  type ConstellationRejected,
  ConstellationResult,
  SECRET_REQUEST_MAX_TIMEOUT_MS,
  type SessionId,
} from "@polaris/protocol";
import { Effect } from "effect";
import type {
  UserDecisionInput,
  UserDecisionOutcome as Outcome,
} from "../../engine/userDecisions.ts";
import { UserDecisionOutcome } from "../../engine/userDecisions.ts";
import type { ServiceError } from "../../services.ts";
import { sessionBinding } from "../binding.ts";
import type { NavigatorHooks } from "../tools/navigator.ts";
import { type ConstellationCommands, rejection } from "../tools/shared.ts";

export type AskUser = (
  sessionId: SessionId,
  input: UserDecisionInput
) => Effect.Effect<Outcome, ServiceError>;

/** Inside Codex's Polaris tool timeout, which allows the longest Secret Request plus a minute. */
export const DECISION_TIMEOUT_MS = SECRET_REQUEST_MAX_TIMEOUT_MS;

interface Reply {
  readonly summary: string;
  readonly next: string;
}

const replyOf = (outcome: Outcome): Effect.Effect<Reply, ConstellationRejected> =>
  UserDecisionOutcome.$match(outcome, {
    Answered: ({ text }) =>
      Effect.succeed({
        summary: `The user answered: ${text}`,
        next: "Act on the answer: steer the Lead with message_lead if it changes the plan.",
      }),
    Dismissed: ({ reason }) =>
      Effect.succeed({
        summary: reason === null ? "The user dismissed it." : `The user dismissed it: ${reason}`,
        next: "Don't ask again unless something changes; carry on with what the user has said.",
      }),
    TimedOut: () =>
      Effect.succeed({
        summary: "No answer in time; the question was withdrawn.",
        next: "End your Turn. The user can reply in chat; ask again only if it still blocks the work.",
      }),
    Cancelled: ({ reason }) =>
      Effect.succeed({
        summary: `The question ended unanswered: ${reason}.`,
        next: "End your Turn; the user can reply in chat.",
      }),
    NoTurn: () =>
      Effect.fail(
        rejection(
          "E-NO-TURN",
          "This session has no Turn in flight to ask on",
          "Call message_user while you're working on a Turn."
        )
      ),
    NotFound: () =>
      Effect.fail(
        rejection("E-SESSION", "This session can't reach the user", "Steer the Lead instead.")
      ),
  });

const UPDATE: Reply = {
  summary: "Shown to the user.",
  next: "Carry on. An update notifies no one; use kind decision when you need an answer.",
};

/** The `messageUser` hook for `attachNavigatorHooks`, over the Engine's decisions. */
export const messageUserHook =
  (
    commands: ConstellationCommands,
    askUser: AskUser,
    timeoutMs = DECISION_TIMEOUT_MS
  ): NavigatorHooks["messageUser"] =>
  (input, { binding }) =>
    Effect.gen(function* () {
      const reply =
        input.kind === "update"
          ? UPDATE
          : yield* askUser(binding.sessionId, {
              text: input.text,
              options: input.options ?? [],
              timeoutMs,
            }).pipe(
              Effect.mapError(() =>
                rejection(
                  "E-UNAVAILABLE",
                  "Polaris couldn't put the question to the user",
                  "Try again, or say it in your reply."
                )
              ),
              Effect.flatMap(replyOf)
            );

      // The graph's revision, so the result reads like every other Navigator tool's.
      const current = yield* commands.status(
        sessionBinding(binding),
        binding.constellationId,
        false
      );

      return new ConstellationResult({
        summary: reply.summary,
        next: reply.next,
        revision: current.revision,
        sequence: null,
      });
    });
