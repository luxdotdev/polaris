import { ExposureRpcs } from "@polaris/protocol";
import { Context, Effect, Layer, Stream } from "effect";
import { Exposure } from "../exposure/service.ts";
import { FileSearch } from "../files/FileSearch.ts";
import { OriginApprovals } from "../requests/approvals/service.ts";
import { RequestSends } from "../requests/sendsService.ts";
import { EventStore } from "../store/EventStore.ts";
import { cacheScopedBuild, lazyRpcLayer } from "./lazy.ts";

/** Exposure, built on first use over the Daemon's Requests; its RPCs and MCP's `exposure` share it. */
export const lazyExposure = Layer.fromBuild((memoMap, scope) =>
  Effect.gen(function* () {
    const context = yield* Effect.context<RequestSends | OriginApprovals | FileSearch>();

    const load = yield* cacheScopedBuild(scope, (attempt) =>
      Effect.gen(function* () {
        const { ExposureLive } = yield* Effect.promise(() => import("../exposure/layer.ts"));

        const built = yield* Layer.buildWithMemoMap(ExposureLive, memoMap, attempt).pipe(
          Effect.provide(context)
        );

        return Context.get(built, Exposure);
      })
    );

    return Context.make(
      Exposure,
      Exposure.of({
        snapshot: (...args) => Effect.flatMap(load, (exposure) => exposure.snapshot(...args)),
        watch: (...args) => Stream.unwrap(Effect.map(load, (exposure) => exposure.watch(...args))),
        probe: (...args) => Effect.flatMap(load, (exposure) => exposure.probe(...args)),
      })
    );
  })
);

/** The Exposure RPCs load with their first call, over the Daemon's one Exposure. */
export const lazyExposureHandlers = Layer.fromBuild((memoMap, scope) =>
  Effect.gen(function* () {
    const context = yield* Effect.context<EventStore | Exposure>();

    const load = yield* cacheScopedBuild(scope, (attempt) =>
      Effect.gen(function* () {
        const { ExposureRpcsLive } = yield* Effect.promise(() => import("../exposure/rpcs.ts"));

        return yield* Layer.buildWithMemoMap(ExposureRpcsLive, memoMap, attempt).pipe(
          Effect.provide(context)
        );
      })
    );

    return yield* Layer.buildWithMemoMap(lazyRpcLayer(ExposureRpcs, load), memoMap, scope);
  })
);
