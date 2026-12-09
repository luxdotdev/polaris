/**
 * Where drivers report the Plan Limits their Harness exposed (ADR 0001). A thin
 * front for the Usage index's `PlanLimitSink`, which persists them and sends
 * them on `usage.watch`: it keeps the newest reading per window and drops repeats.
 */
import {
  namedPlanEvidence,
  type PlanEvidence,
  type PlanLimit,
  planLimitKey,
  withPlanEvidence,
} from "@polaris/protocol";
import { Context, Effect, Layer, Queue } from "effect";
import { type PlanLimitObservation, PlanLimitSink } from "../../services.ts";

export class PlanLimitReporter extends Context.Service<
  PlanLimitReporter,
  {
    /** Synchronous, for SDK callbacks and notification handlers. */
    readonly report: (
      limits: ReadonlyArray<PlanLimit>,
      noFiveHour?: PlanLimitObservation,
      plan?: PlanEvidence
    ) => void;
  }
>()("polaris/daemon/harness/PlanLimitReporter") {
  /** Drops every report: for a registry run without the Usage index (scripts, tests). */
  static readonly none = Layer.succeed(
    PlanLimitReporter,
    PlanLimitReporter.of({ report: () => {} })
  );

  /** Requires `PlanLimitSink`. */
  static readonly layer = Layer.effect(
    PlanLimitReporter,
    Effect.gen(function* () {
      const sink = yield* PlanLimitSink;
      const known = new Map<string, PlanLimit>();
      const pending = yield* Queue.unbounded<Effect.Effect<void>>();

      // Blocked on the queue while nothing is reported: no wakeups when idle.
      yield* Effect.forkScoped(Effect.forever(Effect.flatten(Queue.take(pending))));

      return PlanLimitReporter.of({
        report: (limits, noFiveHour, plan) => {
          const evidence =
            plan === undefined ? limits.flatMap((limit) => namedPlanEvidence(limit) ?? []) : [plan];

          if (noFiveHour !== undefined) forgetFiveHour(known, noFiveHour);
          const changed = mergeLimits(known, limits);

          if (changed.length > 0 || evidence.length > 0 || noFiveHour !== undefined)
            Queue.offerUnsafe(pending, sink.reportSnapshot(changed, noFiveHour, evidence));
        },
      });
    })
  );
}

const forgetFiveHour = (known: Map<string, PlanLimit>, reading: PlanLimitObservation) => {
  const at = Date.parse(reading.observedAt);

  for (const [key, limit] of known) {
    if (
      limit.provider === reading.provider &&
      limit.account === reading.account &&
      limit.kind === "five-hour" &&
      Date.parse(limit.observedAt) <= at
    )
      known.delete(key);
  }
};

/** A value that only confirms the last one is re-announced at most this often (ms). */
export const REANNOUNCE_AFTER_MS = 60_000;

const sameValue = (a: PlanLimit, b: PlanLimit) =>
  a.usedPercent === b.usedPercent &&
  a.status === b.status &&
  a.resetsAt === b.resetsAt &&
  a.windowMinutes === b.windowMinutes &&
  a.plan === b.plan;

/** `limits` merged into `known`, newest wins; returns the ones worth sending on. */
export const mergeLimits = (
  known: Map<string, PlanLimit>,
  limits: ReadonlyArray<PlanLimit>
): ReadonlyArray<PlanLimit> => {
  const changed: Array<PlanLimit> = [];

  for (const limit of limits) {
    const key = planLimitKey(limit);
    const previous = known.get(key);
    const at = Date.parse(limit.observedAt);

    if (previous !== undefined) {
      const before = Date.parse(previous.observedAt);

      if (at < before) {
        const merged = withPlanEvidence(previous, limit);

        if (merged !== previous) {
          known.set(key, merged);
          changed.push(limit);
        }

        continue;
      }

      if (sameValue(previous, limit) && at - before < REANNOUNCE_AFTER_MS) continue;
    }

    known.set(key, limit);
    changed.push(limit);
  }

  return changed;
};
