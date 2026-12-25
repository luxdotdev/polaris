import { harnessEntry, type AgentSession, type Task } from "@polaris/protocol";
import { Clock, Effect, Option } from "effect";
import { Availability } from "../../harness/availability/Availability.ts";
import type { ConstellationRecord } from "../../store/constellation.ts";
import { emptyQuota, readQuota, refreshLimitsOf, UsageIndex } from "../../usage/service.ts";
import { finding, refusal } from "../decision.ts";
import { pairOf } from "../sweeps/declare.ts";
import { resetOf } from "./limitWindows.ts";
import { decideSeatQuota } from "./seatQuota.ts";

export const cachedProviders = (availability: Option.Option<Availability["Service"]>) =>
  Option.isNone(availability)
    ? Effect.succeed(null)
    : Effect.map(
        availability.value.get("cache-only"),
        ({ harnesses }) => harnesses.find((row) => row.harness === "fx")?.connectedProviders ?? null
      );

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

  const snapshot = Option.isSome(usage) ? yield* readQuota(usage.value) : emptyQuota;

  for (const { pair } of pairs) yield* refreshLimitsOf(Option.getOrUndefined(usage), pair.harness);
  const availability = yield* Effect.serviceOption(Availability);

  const connected =
    snapshot.limits.length > 0 && pairs.some(({ pair }) => pair.harness === "fx")
      ? yield* cachedProviders(availability)
      : null;

  const now = yield* Clock.currentTimeMillis;

  const findings = pairs.flatMap(({ taskId, pair, existing }) => {
    const name = harnessEntry(pair.harness)?.name ?? pair.harness;
    const label = `${taskId} (${name} · ${pair.model})`;

    const { hold, windows } = decideSeatQuota(pair, existing, snapshot, now, connected);

    if (hold && existing !== undefined)
      return [
        finding(
          "E-PLAN-LIMIT",
          `${label} has an interrupted turn at a plan limit${existing.limitResetsAt == null ? " (reset unknown)" : ` until ${existing.limitResetsAt}`}`,
          "Continue the existing session once capacity returns, or select a different session when the plan has capacity."
        ),
      ];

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
