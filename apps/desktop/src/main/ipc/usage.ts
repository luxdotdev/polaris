/** Usage calls: the report priced for this app, and the Host Settings its Plan Limits follow. */
import type { LiveSession } from "@polaris/client";
import { PLAN_LIMIT_TOOLS_KEY } from "@polaris/protocol";
import { Effect, Schema } from "effect";
import { estimate } from "../estimate.ts";
import { HostDirectory, toIpcError } from "../hosts.ts";
import type { Prices } from "../prices.ts";
import type { Handler } from "./requests.ts";

const onLive = <A, E extends { readonly _tag: string; readonly message: string }>(
  hostKey: string,
  use: (session: LiveSession) => Effect.Effect<A, E>
) =>
  HostDirectory.use((dir) => dir.connection(hostKey)).pipe(
    Effect.flatMap((connection) => connection.session),
    Effect.flatMap(use),
    Effect.mapError(toIpcError)
  );

const done = <E, R>(effect: Effect.Effect<unknown, E, R>) => Effect.as(effect, null);

type UsageMethod =
  | "usage.query"
  | "usage.codexbar"
  | "usage.setCodexbar"
  | "usage.planLimitTools"
  | "usage.setPlanLimitTools";

type UsageHandlers = { readonly [M in UsageMethod]: Handler<M> };

export const usageHandlers = (prices: Prices): UsageHandlers => ({
  "usage.query": ({ hostKey, ...payload }) =>
    onLive(hostKey, (s) => s.client["usage.query"](payload)).pipe(
      Effect.flatMap((report) =>
        Effect.promise(() => prices.table().catch(() => null)).pipe(
          Effect.map((table) => ({
            report,
            estimates: table === null ? [] : estimate(report.buckets, table),
            pricesFetchedAt: table?.fetchedAt ?? null,
          }))
        )
      )
    ),
  "usage.codexbar": ({ hostKey }) =>
    onLive(hostKey, (s) => s.client["settings.get"]({ key: "usage.codexbar", scope: "host" })).pipe(
      Effect.map(({ value }) => (Schema.is(Schema.Boolean)(value) ? value : null))
    ),
  "usage.setCodexbar": ({ hostKey, enabled }) =>
    onLive(hostKey, (s) =>
      s.client["settings.set"]({ key: "usage.codexbar", scope: "host", value: enabled })
    ).pipe(done),
  "usage.planLimitTools": ({ hostKey }) =>
    onLive(hostKey, (s) =>
      s.client["settings.get"]({ key: PLAN_LIMIT_TOOLS_KEY, scope: "host" })
    ).pipe(Effect.map(({ value }) => value !== false)),
  "usage.setPlanLimitTools": ({ hostKey, enabled }) =>
    onLive(hostKey, (s) =>
      s.client["settings.set"]({ key: PLAN_LIMIT_TOOLS_KEY, scope: "host", value: enabled })
    ).pipe(done),
});
