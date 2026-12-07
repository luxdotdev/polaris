/** Handlers for `usage.query` and `usage.watch` (capability `usage`). */
import { QueryUsage, UsageStreamItem, WatchUsage } from "@polaris/protocol";
import { Context, Effect, Stream } from "effect";
import { RpcGroup } from "effect/rpc";
import { ClientCapabilities } from "../engine/rpc.ts";
import { UsageIndex } from "./service.ts";

export class UsageRpcs extends RpcGroup.make(QueryUsage, WatchUsage) {}

/** Requires `UsageIndex`. */
export const UsageRpcsLive = UsageRpcs.toLayer(
  Effect.gen(function* () {
    const index = yield* UsageIndex;

    return {
      "usage.query": (query) => index.query(query),
      "usage.watch": (_query, { client }) => {
        const capabilities = Context.getOrUndefined(client.annotations, ClientCapabilities) ?? [];

        return index.changes.pipe(
          Stream.filter((item) => {
            if (UsageStreamItem.guards.PlanLimitRemoved(item))
              return capabilities.includes("usage.plan-limit-removals");

            if (!UsageStreamItem.guards.PlanLimitChanged(item)) return true;

            if (capabilities.includes("usage.plan-limit-sources")) return true;
            const { account, harness, provider } = item.limit;

            return account === null && harness === provider;
          })
        );
      },
    };
  })
);
