import { Effect, Predicate, Stream } from "effect";
import type { EventStore, LiveItem } from "../../store/EventStore.ts";
import type { DaemonDiagnosticsController } from "./index.ts";
import { isBudgetExceeded, type ProfileBudgets } from "./profileMetrics.ts";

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

/** Only a live, measured request-to-first-token breach can start a Daemon capture. */
export const observeProfileBudget = (
  store: EventStore["Service"],
  diagnostics: DaemonDiagnosticsController,
  budgets: ProfileBudgets | undefined
) =>
  Effect.gen(function* () {
    const stream = yield* store.subscribe({
      filter: (item) => {
        const observedMs = turnLatency(item);

        return (
          observedMs !== null && isBudgetExceeded({ metric: "turn-latency", observedMs }, budgets)
        );
      },
    });

    yield* Stream.runForEach(stream, (item) =>
      Effect.sync(() => {
        const observedMs = turnLatency(item);

        if (observedMs !== null) {
          void diagnostics
            .reportBudgetBreach({ metric: "turn-latency", observedMs })
            .catch(ignoreBudgetBreachError);
        }
      })
    );
  }).pipe(Effect.scoped, Effect.forever);
