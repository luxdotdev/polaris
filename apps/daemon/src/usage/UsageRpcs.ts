/** Handlers for `usage.query` and `usage.watch` (capability `usage`). */
import {
  PlanLimit,
  planLimitKey,
  QueryUsage,
  type SessionId,
  type UsageBucket,
  UsageReport,
  UsageStreamItem,
  WatchUsage,
} from "@polaris/protocol";
import { Context, Effect, Option, Stream } from "effect";
import { type Rpc, RpcGroup } from "effect/rpc";
import { ClientCapabilities } from "../engine/rpc.ts";
import { holdsUserAccess } from "../userAccess/connection.ts";
import { EventStore } from "../store/EventStore.ts";
import { actorOf } from "../transport/actor.ts";
import { UsageIndex } from "./service.ts";

const redacted = (limit: PlanLimit) => PlanLimit.make({ ...limit, account: null });

const updated = (limit: PlanLimit) => UsageStreamItem.cases.PlanLimitChanged.make({ limit });

const redactRemoval = (
  item: typeof UsageStreamItem.cases.PlanLimitRemoved.Type,
  known: ReadonlyArray<PlanLimit>
): ReadonlyArray<UsageStreamItem> => {
  const { provider, kind, scope } = item;
  const retained = new Map<string, PlanLimit>();

  for (const limit of known) {
    if (
      limit.provider !== provider ||
      limit.kind !== kind ||
      (scope !== undefined && limit.scope !== scope)
    )
      continue;
    const plain = redacted(limit);
    const key = planLimitKey(plain);
    const previous = retained.get(key);

    if (previous === undefined || Date.parse(previous.observedAt) <= Date.parse(limit.observedAt))
      retained.set(key, plain);
  }

  return [
    UsageStreamItem.cases.PlanLimitRemoved.make({ ...item, account: null }),
    ...[...retained.values()].map(updated),
  ];
};

/**
 * Buckets of sessions `shown` keeps; a pair of running paired Sweeps sees only its own (V-421).
 * One no session is linked to may be its sibling's Subagent, so it is left out (V-426).
 */
const keptBuckets = (
  buckets: ReadonlyArray<UsageBucket>,
  shown: ((sessionId: SessionId) => boolean) | null
) =>
  shown === null
    ? buckets
    : buckets.filter((bucket) => bucket.sessionId !== null && shown(bucket.sessionId));

export class UsageRpcs extends RpcGroup.make(QueryUsage, WatchUsage) {}

/** Requires `UsageIndex`. */
export const UsageRpcsLive = UsageRpcs.toLayer(
  Effect.gen(function* () {
    const index = yield* UsageIndex;

    const models = Option.getOrNull(
      Option.map(yield* Effect.serviceOption(EventStore), (store) => store.model)
    );

    // Paired-Sweep confinement (V-421) loads on the first agent read, never at startup.
    const shownTo = (client: Rpc.ServerClient) => {
      const reader = actorOf(client);

      return reader.kind === "user"
        ? Effect.succeed(null)
        : Effect.flatMap(
            Effect.promise(() => import("../constellation/sweeps/feeds.ts")),
            ({ shownSessions }) => shownSessions(reader, models)
          );
    };

    return {
      "usage.query": (query, { client }) =>
        Effect.flatMap(
          index.query(query, () => holdsUserAccess(client.annotations)),
          (report) =>
            Effect.map(shownTo(client), (shown) =>
              shown === null
                ? report
                : new UsageReport({
                    buckets: keptBuckets(report.buckets, shown),
                    indexedAt: report.indexedAt,
                    indexing: report.indexing,
                    codexbarFound: report.codexbarFound,
                  })
            )
        ),
      "usage.watch": (_query, { client }) => {
        const capabilities = Context.getOrUndefined(client.annotations, ClientCapabilities) ?? [];
        const sources = capabilities.includes("usage.plan-limit-sources");
        const removals = capabilities.includes("usage.plan-limit-removals");
        const exact = capabilities.includes("usage.plan-limit-window-removals");
        const evidence = capabilities.includes("usage.plan-evidence");
        const user = () => holdsUserAccess(client.annotations);

        return index.changes(user).pipe(
          Stream.filter((item) => {
            if (UsageStreamItem.guards.PlanLimitRemoved(item)) {
              if (!sources && item.account !== null) return false;

              return exact || (removals && item.kind === "five-hour" && item.scope === undefined);
            }

            // Unlike a reading, one account's plan would hide other accounts' windows once redacted.
            if (UsageStreamItem.guards.PlanEvidenceChanged(item))
              return evidence && (item.evidence.account === null || (sources && user()));

            if (sources || !UsageStreamItem.guards.PlanLimitChanged(item)) return true;
            const { account, harness, provider } = item.limit;

            return account === null && harness === provider;
          }),
          Stream.mapEffect((item): Effect.Effect<ReadonlyArray<UsageStreamItem>> => {
            if (user() || !sources) return Effect.succeed([item]);

            return UsageStreamItem.match(item, {
              UsageChanged: () => Effect.succeed([item]),
              PlanEvidenceChanged: () => Effect.succeed([item]),
              PlanLimitChanged: ({ limit }) => Effect.succeed([updated(redacted(limit))]),
              PlanLimitRemoved: (removal) =>
                Effect.map(index.planLimits, (known) => redactRemoval(removal, known)),
            });
          }),
          Stream.flattenIterable,
          Stream.mapEffect((item): Effect.Effect<ReadonlyArray<UsageStreamItem>> =>
            UsageStreamItem.guards.UsageChanged(item)
              ? Effect.map(shownTo(client), (shown) => {
                  const buckets = keptBuckets(item.buckets, shown);

                  // Every bucket hidden: the change itself is a sibling's activity (V-426).
                  if (buckets.length === 0 && item.buckets.length > 0) return [];

                  return [UsageStreamItem.cases.UsageChanged.make({ ...item, buckets })];
                })
              : Effect.succeed([item])
          ),
          Stream.flattenIterable
        );
      },
    };
  })
);
