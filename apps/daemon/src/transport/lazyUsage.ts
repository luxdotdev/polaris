import { existsSync } from "node:fs";
import { join } from "node:path";
import type { PlanLimit } from "@polaris/protocol";
import { Context, Effect, Layer, Scope, Stream, SubscriptionRef } from "effect";
import { paths } from "../paths.ts";
import { type PlanLimitObservation, PlanLimitSink } from "../services.ts";
import { emptyQuota, readQuota, UsageIndex } from "../usage/service.ts";
import type { UsageSessions } from "../usage/sessions.ts";
import { LimitSourceCache, type SourceInventory } from "../usage/sources/cache.ts";
import { type LimitSourceOptions, startLimitSources } from "../usage/sources/index.ts";
import type { UsageIndexOptions } from "../usage/UsageIndex.ts";
import { cacheScopedBuild } from "./lazy.ts";

/**
 * The Usage index and its Plan Limit sink, loaded on the first Usage request or reported Plan
 * Limit. Until then no Plan Limit is known, as in a loaded index that has not opened its store.
 */
export const lazyUsage = (options: UsageIndexOptions, sources?: LimitSourceOptions) =>
  Layer.fromBuild((memoMap, scope) =>
    Effect.gen(function* () {
      const context = yield* Effect.context<UsageSessions>();
      // Shutdown stops source refreshes before closing the Usage database.
      const indexScope = yield* Scope.fork(scope);
      const quotaVersion = yield* SubscriptionRef.make(0);
      let loaded: UsageIndex["Service"] | null = null;

      let external:
        | { readonly codexbarFound: boolean; readonly refresh: Effect.Effect<void> }
        | undefined;

      const load = yield* cacheScopedBuild(indexScope, (attempt) =>
        Effect.gen(function* () {
          const module = yield* Effect.promise(() => import("../usage/UsageIndex.ts"));

          const usageOptions =
            external === undefined || sources === undefined
              ? options
              : {
                  ...options,
                  codexbarFound: Effect.succeed(external.codexbarFound),
                  refreshLimitSources: external.refresh,
                  codexBarSetting: sources.codexBarSetting,
                };

          const built = yield* Layer.buildWithMemoMap(
            module.UsageIndexLive({ ...usageOptions, quotaVersion }),
            memoMap,
            attempt
          ).pipe(Effect.provide(context), Effect.orDie);

          loaded = Context.get(built, UsageIndex);

          return {
            index: loaded,
            sink: Context.get(built, PlanLimitSink),
            cache: Context.get(built, LimitSourceCache),
          };
        })
      );

      const report = (limit: PlanLimit) => Effect.flatMap(load, ({ sink }) => sink.report(limit));

      const reportSnapshot: PlanLimitSink["Service"]["reportSnapshot"] = (
        windows,
        absence,
        plans
      ) => Effect.flatMap(load, ({ sink }) => sink.reportSnapshot(windows, absence, plans));

      const noFiveHour = (observation: PlanLimitObservation) =>
        Effect.flatMap(load, ({ sink }) => sink.noFiveHour(observation));

      const reconcile = (inventory: SourceInventory) =>
        Effect.suspend(() => {
          if (loaded === null && !existsSync(options.dbPath ?? join(paths().root, "usage.sqlite")))
            return Effect.void;

          return Effect.flatMap(load, ({ cache }) => cache.reconcile(inventory));
        });

      if (sources !== undefined) {
        external = yield* Scope.provide(
          startLimitSources(sources, report, noFiveHour, reconcile),
          scope
        );
      }

      return Context.make(
        UsageIndex,
        UsageIndex.of({
          refresh: (harnesses) => Effect.flatMap(load, ({ index }) => index.refresh(harnesses)),
          query: (query, userAccess) =>
            Effect.flatMap(load, ({ index }) => index.query(query, userAccess)),
          responses: (query) => Effect.flatMap(load, ({ index }) => index.responses(query)),
          changes: (userAccess) =>
            Stream.unwrap(Effect.map(load, ({ index }) => index.changes(userAccess))),
          cachedPlanLimits: Effect.suspend(() => {
            if (loaded !== null) return loaded.cachedPlanLimits ?? loaded.planLimits;

            return existsSync(options.dbPath ?? join(paths().root, "usage.sqlite"))
              ? Effect.flatMap(load, ({ index }) => index.cachedPlanLimits ?? index.planLimits)
              : Effect.succeed([]);
          }),
          cachedQuota: Effect.suspend(() => {
            if (loaded !== null) return readQuota(loaded);

            return existsSync(options.dbPath ?? join(paths().root, "usage.sqlite"))
              ? Effect.flatMap(load, ({ index }) => readQuota(index))
              : Effect.succeed(emptyQuota);
          }),
          quotaVersion,
          planLimits: Effect.suspend(() =>
            loaded === null ? Effect.succeed([]) : loaded.planLimits
          ),
        })
      ).pipe(Context.add(PlanLimitSink, PlanLimitSink.of({ report, reportSnapshot, noFiveHour })));
    })
  );
