/** The Usage index's service tag, apart from its implementation so the Daemon can load that on first use. */
import type {
  HarnessKind,
  PlanEvidence,
  PlanLimit,
  SessionId,
  UsageReport,
  UsageStreamItem,
} from "@polaris/protocol";
import { Context, Effect, type Scope, type Stream, type SubscriptionRef } from "effect";
import type { UsageHarness } from "./indexer.ts";
import type { UsageResponseQuery, UsageResponses } from "./responses.ts";

/** No account id on a running Harness proves which account an account-keyed reading belongs to. */
export const isActiveHarnessLimit = (harness: HarnessKind, limit: PlanLimit) =>
  limit.source === "harness" &&
  limit.account === null &&
  limit.provider === harness &&
  limit.harness === harness;

export interface UsageQuery {
  readonly from: string;
  readonly to: string;
  readonly harness: HarnessKind | null;
  readonly sessionId: SessionId | null;
}

export interface QuotaSnapshot {
  readonly limits: ReadonlyArray<PlanLimit>;
  readonly plans: ReadonlyArray<PlanEvidence>;
}

export const emptyQuota: QuotaSnapshot = { limits: [], plans: [] };

export class UsageIndex extends Context.Service<
  UsageIndex,
  {
    /** Brings the index up to date with the logs (only what was appended since the last pass). */
    readonly refresh: (harnesses?: ReadonlyArray<UsageHarness>) => Effect.Effect<void>;
    /** Answers after a pass or ~250 ms; if user access is refused, only reads the cache. */
    readonly query: (query: UsageQuery, userAccess?: () => boolean) => Effect.Effect<UsageReport>;
    readonly responses: (query: UsageResponseQuery) => Effect.Effect<UsageResponses>;
    /** Known Plan Limits, then live changes. A subscription without user access only listens. */
    readonly changes: (userAccess?: () => boolean) => Stream.Stream<UsageStreamItem>;
    /** Persisted readings for dispatch; never refreshes sources. */
    readonly cachedPlanLimits?: Effect.Effect<ReadonlyArray<PlanLimit>>;
    readonly cachedQuota?: Effect.Effect<QuotaSnapshot>;
    readonly quotaVersion?: SubscriptionRef.SubscriptionRef<number>;
    /**
     * Has Antigravity's Plan Limits read now, then every few minutes until the scope closes. The
     * reads are queued, never awaited.
     */
    readonly keepAgyLimits?: Effect.Effect<void, never, Scope.Scope>;
    /** The latest value of every Plan Limit window known (the Reviewer's near-limit note). */
    readonly planLimits: Effect.Effect<ReadonlyArray<PlanLimit>>;
  }
>()("polaris/daemon/usage/UsageIndex") {}

export const readQuota = (usage: UsageIndex["Service"]) => {
  if (Object.hasOwn(usage, "cachedQuota") && usage.cachedQuota !== undefined)
    return usage.cachedQuota;
  const cached = Object.hasOwn(usage, "cachedPlanLimits") ? usage.cachedPlanLimits : undefined;

  return Effect.map(cached ?? usage.planLimits, (limits) => ({ limits, plans: [] }));
};

/**
 * Keeps the readings a decision about `harness` uses fresh while the scope is open. Only
 * Antigravity needs asking: the other Harnesses report their limits as their sessions run.
 */
export const keepLimitsOf = (
  usage: UsageIndex["Service"] | undefined,
  harness: string | undefined
): Effect.Effect<void, never, Scope.Scope> =>
  harness === "antigravity" && usage !== undefined && Object.hasOwn(usage, "keepAgyLimits")
    ? (usage.keepAgyLimits ?? Effect.void)
    : Effect.void;

/** Queues one fresh reading for the next decision about `harness`; this one uses the cache. */
export const refreshLimitsOf = (
  usage: UsageIndex["Service"] | undefined,
  harness: string | undefined
) => Effect.scoped(keepLimitsOf(usage, harness));
