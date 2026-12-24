import { PlanLimit, planLimitKey, UsageStreamItem } from "@polaris/protocol";
import { Context, type Effect } from "effect";
import type { PlanLimitObservation } from "../../services.ts";
import type { LimitHistory } from "../limitHistory.ts";
import type { UsageWriter } from "../writer.ts";

export const accountKey = ({
  provider,
  account,
}: Pick<PlanLimitObservation, "provider" | "account">) => JSON.stringify([provider, account]);

export const absenceKey = (identity: string) => `plan-limit-no-five-hour:${identity}`;

export interface SourceInventory {
  readonly source: "agy" | "codexbar";
  readonly keys: ReadonlySet<string>;
  readonly accounts: ReadonlySet<string>;
  readonly uncertainFiveHour: ReadonlySet<string>;
  readonly unavailable: ReadonlySet<string>;
  readonly maxLimits: number;
  readonly maxAccounts: number;
}

export const emptyCodexBar: SourceInventory = {
  source: "codexbar",
  keys: new Set(),
  accounts: new Set(),
  uncertainFiveHour: new Set(),
  unavailable: new Set(),
  maxLimits: 0,
  maxAccounts: 0,
};

/** Antigravity CLI is signed out: none of its windows is anyone's now. */
export const emptyAgy: SourceInventory = { ...emptyCodexBar, source: "agy" };

export class LimitSourceCache extends Context.Service<
  LimitSourceCache,
  {
    readonly reconcile: (inventory: SourceInventory) => Effect.Effect<void>;
  }
>()("polaris/daemon/usage/LimitSourceCache") {}

const belongsTo = (inventory: SourceInventory, limit: PlanLimit) =>
  inventory.source === "codexbar"
    ? limit.source === "codexbar"
    : limit.source === "harness" && limit.provider === "antigravity";

const fallback = (inventory: SourceInventory, limit: PlanLimit) =>
  inventory.unavailable.has(limit.provider) ||
  (limit.kind === "five-hour" &&
    limit.scope === null &&
    inventory.uncertainFiveHour.has(accountKey(limit)));

const newest = <A extends PlanLimitObservation>(left: A, right: A) =>
  Date.parse(right.observedAt) - Date.parse(left.observedAt);

const retiredLimits = (inventory: SourceInventory, limits: Map<string, PlanLimit>) => {
  const unmatched = [...limits.values()].filter(
    (limit) => belongsTo(inventory, limit) && !inventory.keys.has(planLimitKey(limit))
  );

  const retained = new Set(
    unmatched
      .filter((limit) => fallback(inventory, limit))
      .sort(newest)
      .slice(0, Math.max(0, inventory.maxLimits - inventory.keys.size))
      .map(planLimitKey)
  );

  return unmatched.filter((limit) => !retained.has(planLimitKey(limit)));
};

const retiredAbsences = (inventory: SourceInventory, absent: Map<string, PlanLimitObservation>) => {
  if (inventory.source !== "codexbar") return [];

  const unmatched = [...absent.values()].filter(
    (reading) => reading.source === "codexbar" && !inventory.accounts.has(accountKey(reading))
  );

  const retained = new Set(
    unmatched
      .filter(({ provider }) => inventory.unavailable.has(provider))
      .sort(newest)
      .slice(0, Math.max(0, inventory.maxAccounts - inventory.accounts.size))
      .map(accountKey)
  );

  return unmatched.flatMap((reading) => {
    const key = accountKey(reading);

    return retained.has(key) ? [] : [key];
  });
};

const resetForecasts = (
  limits: Map<string, PlanLimit>,
  writer: UsageWriter,
  affected: ReadonlySet<string>
) => {
  if (affected.size === 0) return [];
  const revised: Array<PlanLimit> = [];

  for (const limit of limits.values()) {
    if (limit.source !== "harness" || limit.weeklyPerSession === null) continue;
    const key = planLimitKey(limit);
    const fiveHour = planLimitKey({ ...limit, kind: "five-hour" });

    if (affected.has(key) || affected.has(fiveHour)) {
      const next = PlanLimit.make({ ...limit, weeklyPerSession: null });
      writer.putPlanLimit(next);
      revised.push(next);
    }
  }

  return revised;
};

export const pruneSource = (
  inventory: SourceInventory,
  limits: Map<string, PlanLimit>,
  absent: Map<string, PlanLimitObservation>,
  writer: UsageWriter,
  history: LimitHistory
) => {
  const dropped = retiredLimits(inventory, limits);
  const observations = retiredAbsences(inventory, absent);

  const disabled = inventory === emptyCodexBar;

  if (!disabled && dropped.length === 0 && observations.length === 0) return [];
  let revised: ReadonlyArray<PlanLimit> = [];

  writer.transaction(() => {
    if (disabled) revised = resetForecasts(limits, writer, history.clearCodexBar());

    for (const limit of dropped) {
      const key = planLimitKey(limit);
      writer.deletePlanLimit(key);
      history.clear(key);
    }

    for (const identity of observations) writer.deleteMeta(absenceKey(identity));
  });

  for (const identity of observations) absent.delete(identity);

  const removals = dropped.map(({ provider, account, kind, scope }) => {
    limits.delete(planLimitKey({ provider, account, kind, scope }));

    return UsageStreamItem.cases.PlanLimitRemoved.make({ provider, account, kind, scope });
  });

  for (const limit of revised) limits.set(planLimitKey(limit), limit);

  return [
    ...removals,
    ...revised.map((limit) => UsageStreamItem.cases.PlanLimitChanged.make({ limit })),
  ];
};
