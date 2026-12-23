import { Context, Effect, Layer } from "effect";
import { paths } from "../paths.ts";
import { SharedMemory } from "../sharedMemory/service.ts";
import { cacheScopedBuild } from "./lazy.ts";

/** One store for owner RPCs, MCP and Harness startup, loaded on its first use. */
export const lazySharedMemory = Layer.fromBuild((memoMap, scope) =>
  Effect.gen(function* () {
    const root = paths().root;

    const load = yield* cacheScopedBuild(scope, (attempt) =>
      Effect.gen(function* () {
        const { sharedMemoryLayer } = yield* Effect.promise(
          () => import("../sharedMemory/store/index.ts")
        );

        const built = yield* Layer.buildWithMemoMap(sharedMemoryLayer(root), memoMap, attempt);

        return Context.get(built, SharedMemory);
      })
    );

    return Context.make(
      SharedMemory,
      SharedMemory.of({
        search: (...args) => Effect.flatMap(load, (memory) => memory.search(...args)),
        read: (...args) => Effect.flatMap(load, (memory) => memory.read(...args)),
        brief: (...args) => Effect.flatMap(load, (memory) => memory.brief(...args)),
        create: (...args) => Effect.flatMap(load, (memory) => memory.create(...args)),
        revise: (...args) => Effect.flatMap(load, (memory) => memory.revise(...args)),
        forget: (...args) => Effect.flatMap(load, (memory) => memory.forget(...args)),
        applyApproved: (...args) => Effect.flatMap(load, (memory) => memory.applyApproved(...args)),
      })
    );
  })
);
