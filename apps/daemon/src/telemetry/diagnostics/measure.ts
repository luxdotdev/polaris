import type { ProfileBudgets } from "@polaris/telemetry/profileBudget";
import { Effect, Predicate, Stream } from "effect";
import type { EventStore, LiveItem } from "../../store/EventStore.ts";
import type { DaemonDiagnosticsController, ProfileBreachResult } from "./index.ts";

const ignoreBudgetBreachError = () => {};

const turnLatency = (item: LiveItem): number | null => {
  if (!Predicate.isTagged(item, "Event")) return null;
  const { event } = item.envelope;

  return Predicate.isTagged(event, "TurnItemCompleted") &&
    event.subagentId === null &&
    Predicate.isTagged(event.item, "AssistantMessage")
    ? (event.item.stats?.latencyMs ?? null)
    : null;
};

export interface BudgetObservation {
  readonly subscribed: () => void;
  readonly completed: (observedMs: number, result: ProfileBreachResult) => void;
}

/** Only a live, measured request-to-first-token breach can start a Daemon capture. */
export const observeProfileBudget = (
  store: EventStore["Service"],
  diagnostics: DaemonDiagnosticsController,
  budgets: ProfileBudgets | undefined,
  observation?: BudgetObservation
) =>
  Effect.gen(function* () {
    // Loaded once CPU Profiles are on, to keep it out of the Daemon's start-up imports.
    const { isBudgetExceeded } = yield* Effect.promise(
      () => import("@polaris/telemetry/profileBudget")
    );

    const stream = yield* store.subscribe({
      filter: (item) => {
        const observedMs = turnLatency(item);

        return (
          observedMs !== null && isBudgetExceeded({ metric: "turn-latency", observedMs }, budgets)
        );
      },
    });

    observation?.subscribed();

    yield* Stream.runForEach(stream, (item) =>
      Effect.sync(() => {
        const observedMs = turnLatency(item);

        if (observedMs !== null) {
          void diagnostics
            .reportBudgetBreach({ metric: "turn-latency", observedMs })
            .then(function observedBudget(result) {
              observation?.completed(observedMs, result);
            })
            .catch(ignoreBudgetBreachError);
        }
      })
    );
  }).pipe(Effect.scoped, Effect.forever);
