import {
  claudePlanWindows,
  harnessEntry,
  planLimitResetPassed,
  type AgentSession,
  type Task,
} from "@polaris/protocol";
import { Clock, Effect, Option } from "effect";
import { Availability } from "../../harness/availability/Availability.ts";
import type { ConstellationRecord } from "../../store/constellation.ts";
import { UsageIndex } from "../../usage/service.ts";
import { finding, refusal } from "../decision.ts";
import { pairOf } from "../sweeps/declare.ts";
import { reachedWindows, resetOf } from "./limitWindows.ts";

export const checkPairQuotas = Effect.fnUntraced(function* (
  record: ConstellationRecord,
  requests: ReadonlyArray<{
    readonly task: Task | undefined;
    readonly existing?: AgentSession | undefined;
  }>
) {
  const pairs = requests.flatMap(({ task, existing }) => {
    const pair = pairOf(task);

    return task === undefined || pair === null ? [] : [{ taskId: task.id, pair, existing }];
  });

  if (pairs.length === 0) return;
  const usage = yield* Effect.serviceOption(UsageIndex);

  const limits = Option.isSome(usage)
    ? yield* usage.value.cachedPlanLimits ?? usage.value.planLimits
    : [];

  const availability = yield* Effect.serviceOption(Availability);

  const connected =
    limits.length > 0 &&
    Option.isSome(availability) &&
    pairs.some(({ pair }) => pair.harness === "fx")
      ? ((yield* availability.value.get("cache-only")).harnesses.find((row) => row.harness === "fx")
          ?.connectedProviders ?? null)
      : null;

  const now = yield* Clock.currentTimeMillis;
  const ultraSince = claudePlanWindows(limits).ultraSince(null);

  const obsolete = (existing: AgentSession) =>
    ultraSince !== null &&
    existing.fiveHourLimitAt !== undefined &&
    Date.parse(ultraSince) >= Date.parse(existing.fiveHourLimitAt);

  const findings = pairs.flatMap(({ taskId, pair, existing }) => {
    const name = harnessEntry(pair.harness)?.name ?? pair.harness;
    const label = `${taskId} (${name} · ${pair.model})`;

    if (
      existing?.state === "limited" &&
      existing.harness === pair.harness &&
      existing.model === pair.model &&
      !planLimitResetPassed(existing.limitResetsAt, now) &&
      !obsolete(existing)
    )
      return [
        finding(
          "E-PLAN-LIMIT",
          `${label} has an interrupted turn at a plan limit${existing.limitResetsAt == null ? " (reset unknown)" : ` until ${existing.limitResetsAt}`}`,
          "Continue the existing session once capacity returns, or select a different session when the plan has capacity."
        ),
      ];

    const windows = reachedWindows(pair, limits, now, connected);

    if (windows.length === 0) return [];
    const reset = resetOf(windows);
    const kind = [...new Set(windows.map((limit) => limit.kind))].join(", ");

    return [
      finding(
        "E-PLAN-LIMIT",
        `${label} reached its ${kind} plan limit${reset === null ? " (reset unknown)" : ` until ${reset}`}`,
        reset === null
          ? "Dispatch again once this pair's plan has capacity."
          : `Dispatch again after ${reset}.`
      ),
    ];
  });

  if (findings.length > 0) return yield* refusal(record, findings);
});
