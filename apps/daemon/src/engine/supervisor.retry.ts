import { DomainEvent, type SessionId, type Timestamp } from "@polaris/protocol";
import { Effect, Stream } from "effect";
import { activeAttempt } from "../constellation/projections.ts";
import type { TurnRetryGuard } from "../harness/HarnessDriver.ts";
import { type EventStore, LiveItem } from "../store/EventStore.ts";

export const attemptRetryGuard = (
  store: EventStore["Service"],
  sessionId: SessionId,
  startedAt: Timestamp
): Effect.Effect<TurnRetryGuard | null> =>
  Effect.gen(function* () {
    const owners = (yield* store.startupGraphs(sessionId)).flatMap((graph) => {
      const attempt = graph.attempts.findLast(
        (a) =>
          a.sessionId === sessionId &&
          a.startedAt <= startedAt &&
          (a.endedAt == null || a.endedAt >= startedAt)
      );

      return attempt === undefined ? [] : [{ constellationId: graph.id, attempt }];
    });

    if (owners.length === 0) return null;

    const canRetry = Effect.map(store.model, (model) =>
      owners.every(({ constellationId, attempt }) => {
        const graph = model.constellations.get(constellationId)?.graph;
        const current = graph?.attempts.findLast((a) => a.taskId === attempt.taskId);

        return (
          graph !== undefined &&
          graph.state !== "archived" &&
          graph.state !== "completed" &&
          current?.id === attempt.id &&
          activeAttempt(current)
        );
      })
    );

    const awaitCancellation = Effect.scoped(
      Effect.gen(function* () {
        const changes = yield* store.subscribe({
          sessionId,
          includeConstellation: true,
          filter: (item) =>
            LiveItem.$is("Event")(item) &&
            DomainEvent.isAnyOf([
              "AttemptStarted",
              "AttemptBlocked",
              "AttemptClaimed",
              "AttemptAccepted",
              "AttemptRejected",
              "AttemptSettled",
              "TaskCanceled",
              "ConstellationStateChanged",
            ])(item.envelope.event),
        });

        if (!(yield* canRetry)) return;
        // A dropped subscription cannot prove that the Attempt is still live.
        yield* changes.pipe(
          Stream.takeUntilEffect(() => Effect.map(canRetry, (live) => !live)),
          Stream.runDrain
        );
      })
    );

    return { canRetry, awaitCancellation };
  });
