import { type AgentSession, type Task } from "@polaris/protocol";
import { Clock, Effect, Option, Stream, SubscriptionRef } from "effect";
import { Availability } from "../../harness/availability/Availability.ts";
import { emptyQuota, readQuota, UsageIndex } from "../../usage/service.ts";
import { pairOf } from "../sweeps/declare.ts";
import { cachedProviders } from "./quota.ts";
import { allowsSeat, decideSeatQuota } from "./seatQuota.ts";

export const startupQuota = Effect.fnUntraced(function* (task: Task) {
  const usage = Option.getOrUndefined(yield* Effect.serviceOption(UsageIndex));
  const availability = yield* Effect.serviceOption(Availability);
  const pair = pairOf(task);

  const blocker = Effect.fnUntraced(function* (session: AgentSession) {
    if (pair === null && session.state !== "limited") return null;
    const snapshot = usage === undefined ? emptyQuota : yield* readQuota(usage);
    const now = yield* Clock.currentTimeMillis;

    const connected =
      session.harness === "fx" && snapshot.limits.length > 0
        ? yield* cachedProviders(availability)
        : null;

    const decision = decideSeatQuota(session, session, snapshot, now, connected);

    if (allowsSeat(decision)) return null;
    const resets = decision.windows.map(({ resetsAt }) => resetsAt);

    if (decision.hold) resets.push(session.limitResetsAt ?? null);

    const next = Math.min(
      ...resets
        .flatMap((reset) => (reset === null ? [] : [Date.parse(reset)]))
        .filter((at) => at > now)
    );

    return { retryAt: Number.isFinite(next) ? next : null };
  });

  const version =
    usage !== undefined && Object.hasOwn(usage, "quotaVersion") ? usage.quotaVersion : undefined;

  const watch = Effect.gen(function* () {
    const before = version === undefined ? 0 : yield* SubscriptionRef.get(version);

    const changed =
      version === undefined
        ? null
        : SubscriptionRef.changes(version).pipe(
            Stream.filter((current) => current !== before),
            Stream.take(1),
            Stream.runDrain
          );

    return (sessionChanged: Effect.Effect<void>, retryAt: number | null = null) => {
      const wake = changed === null ? sessionChanged : Effect.raceFirst(sessionChanged, changed);

      if (retryAt === null) return wake;

      return Effect.raceFirst(
        wake,
        Effect.flatMap(Clock.currentTimeMillis, (now) => Effect.sleep(Math.max(0, retryAt - now)))
      );
    };
  });

  return { blocker, watch };
});

export type StartupQuota = Effect.Success<ReturnType<typeof startupQuota>>;
