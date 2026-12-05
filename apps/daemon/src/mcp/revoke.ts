import type { DomainEvent } from "@polaris/protocol";
import { Effect, Match } from "effect";
import { McpTokens } from "./tokens.ts";

/** Apply committed lifecycle events, including replay after restart; each step is idempotent. */
export const revokeMcpBindings = Effect.fn("revokeMcpBindings")(function* (event: DomainEvent) {
  const tokens = yield* McpTokens;
  yield* Match.value(event).pipe(
    Match.tag("AttemptAccepted", (e) => tokens.revokeAttempt(e.attemptId, "accepted")),
    Match.tag("AttemptRejected", (e) => tokens.revokeAttempt(e.attemptId, "sent-back")),
    Match.tag("AttemptSettled", (e) => tokens.revokeAttempt(e.attemptId, "settled")),
    // A sent-back worker's next Attempt in the same session answers on the URL it holds.
    Match.tag("AttemptStarted", (e) =>
      tokens.continueWorker(e.attempt.sessionId, e.constellationId, e.attempt.id)
    ),
    Match.tag("LeadChanged", (e) => tokens.revokeSession(e.from, "lead-changed")),
    Match.tag("SessionStateChanged", (e) =>
      e.state === "archived" ? tokens.revokeSession(e.sessionId, "session-archived") : Effect.void
    ),
    Match.tag("ConstellationStarted", (e) =>
      tokens.advanceLeads(e.constellation.leadSessionId, e.constellationId)
    ),
    Match.tag("NavigatorReleased", (e) => tokens.releaseNavigator(e.sessionId, e.constellationId)),
    // A closed Constellation's Lead keeps its tools, to start the next one.
    Match.tag("ConstellationStateChanged", (e) =>
      Match.value(e.state).pipe(
        Match.when("archived", () =>
          Effect.andThen(
            tokens.revokeWorkers(e.constellationId),
            tokens.closeLeads(e.constellationId)
          )
        ),
        Match.when("completed", () => tokens.closeLeads(e.constellationId)),
        Match.orElse(() => Effect.void)
      )
    ),
    Match.orElse(() => Effect.void)
  );
});
