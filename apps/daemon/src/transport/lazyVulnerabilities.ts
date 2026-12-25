import { VulnerabilityRpcs } from "@polaris/protocol";
import { Context, Effect, Layer, Stream } from "effect";
import { EventStore } from "../store/EventStore.ts";
import { Vulnerabilities } from "../vulnerabilities/service.ts";
import { cacheScopedBuild, lazyRpcLayer } from "./lazy.ts";

/** Vulnerabilities, built on first use; its RPCs and the MCP tools share it (ENG-1085). */
export const lazyVulnerabilities = Layer.fromBuild((memoMap, scope) =>
  Effect.gen(function* () {
    const context = yield* Effect.context<EventStore>();

    const load = yield* cacheScopedBuild(scope, (attempt) =>
      Effect.gen(function* () {
        const { VulnerabilitiesLive } = yield* Effect.promise(
          () => import("../vulnerabilities/layer.ts")
        );

        const built = yield* Layer.buildWithMemoMap(VulnerabilitiesLive, memoMap, attempt).pipe(
          Effect.provide(context)
        );

        return Context.get(built, Vulnerabilities);
      })
    );

    return Context.make(
      Vulnerabilities,
      Vulnerabilities.of({
        command: (...args) => Effect.flatMap(load, (v) => v.command(...args)),
        importReport: (...args) => Effect.flatMap(load, (v) => v.importReport(...args)),
        agent: (...args) => Effect.flatMap(load, (v) => v.agent(...args)),
        book: (...args) => Effect.flatMap(load, (v) => v.book(...args)),
        books: (...args) => Effect.flatMap(load, (v) => v.books(...args)),
        selected: (...args) => Effect.flatMap(load, (v) => v.selected(...args)),
        watchSelected: (...args) =>
          Stream.unwrap(Effect.map(load, (v) => v.watchSelected(...args))),
        seenIn: (...args) => Effect.flatMap(load, (v) => v.seenIn(...args)),
        agentBook: (...args) => Effect.flatMap(load, (v) => v.agentBook(...args)),
        seenBy: (...args) => Effect.flatMap(load, (v) => v.seenBy(...args)),
        earlierHere: (...args) => Effect.flatMap(load, (v) => v.earlierHere(...args)),
        watch: (...args) => Stream.unwrap(Effect.map(load, (v) => v.watch(...args))),
        linkFinding: (...args) => Effect.flatMap(load, (v) => v.linkFinding(...args)),
      })
    );
  })
);

/** The `vulnerabilities.*` RPCs load with their first call, over the Daemon's one service. */
export const lazyVulnerabilityHandlers = Layer.fromBuild((memoMap, scope) =>
  Effect.gen(function* () {
    const context = yield* Effect.context<Vulnerabilities>();

    const load = yield* cacheScopedBuild(scope, (attempt) =>
      Effect.gen(function* () {
        const { VulnerabilityRpcsLive } = yield* Effect.promise(
          () => import("../vulnerabilities/rpc.ts")
        );

        return yield* Layer.buildWithMemoMap(VulnerabilityRpcsLive, memoMap, attempt).pipe(
          Effect.provide(context)
        );
      })
    );

    return yield* Layer.buildWithMemoMap(lazyRpcLayer(VulnerabilityRpcs, load), memoMap, scope);
  })
);
