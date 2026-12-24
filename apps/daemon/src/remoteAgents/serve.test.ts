import { expect, test } from "bun:test";
import { Duration, Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import { makeBenchDriver } from "../harness/bench/BenchDriver.ts";
import { type HarnessDriver, HarnessError } from "../harness/HarnessDriver.ts";
import { HarnessModelLists } from "../harness/HarnessRpcs.ts";
import { HarnessRegistry } from "../services.ts";
import { FAILURE_REMEMBERED, listedModels } from "./serve.ts";

/** A Harness whose listing fails until `works`, counting how often its program is asked. */
const flaky = () => {
  const state = { works: false, asked: 0 };
  const bench = makeBenchDriver("codex");

  const driver: HarnessDriver = {
    ...bench,
    listModels: Effect.suspend(() => {
      state.asked += 1;

      return state.works
        ? (bench.listModels ?? Effect.succeed([]))
        : Effect.fail(new HarnessError({ harness: "codex", message: "signed out" }));
    }),
  };

  const layer = HarnessModelLists.layer.pipe(
    Layer.provide(
      Layer.succeed(HarnessRegistry)({
        get: () => Effect.succeed(driver),
        all: Effect.succeed([driver]),
      })
    ),
    Layer.provideMerge(TestClock.layer())
  );

  const run = <A, E>(
    program: (
      models: Effect.Effect<ReadonlyArray<string>>,
      list: HarnessModelLists["Service"],
      cached: Effect.Effect<ReadonlyArray<string>>
    ) => Effect.Effect<A, E>
  ) =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const list = yield* HarnessModelLists;
          const listed = listedModels(list, yield* Effect.scope);

          return yield* program(
            listed("codex", "3 seconds"),
            list,
            listed("codex", "3 seconds", false)
          );
        })
      ).pipe(Effect.provide(layer))
    );

  return { state, run };
};

const MODELS = ["bench-large", "bench-small"];

// ENG-1198: asking again may start the Harness's program, on every `hosts` call.
test("a Harness whose listing fails is asked again only once the failure is forgotten", async () => {
  const { state, run } = flaky();

  await run((models) =>
    Effect.gen(function* () {
      expect(yield* models).toEqual([]);
      yield* TestClock.adjust(Duration.toMillis(FAILURE_REMEMBERED) - 1);
      expect(yield* models).toEqual([]);
      expect(state.asked).toBe(1);

      // The remembered answers above didn't extend it.
      state.works = true;
      yield* TestClock.adjust(1);
      expect(yield* models).toEqual(MODELS);
      expect(state.asked).toBe(2);
    })
  );
});

test("a listing someone else got is answered while the failure is remembered", async () => {
  const { state, run } = flaky();

  await run((models, list) =>
    Effect.gen(function* () {
      expect(yield* models).toEqual([]);
      state.works = true;
      yield* list({ harness: "codex", refresh: true });

      expect(yield* models).toEqual(MODELS);
      expect(state.asked).toBe(2);
    })
  );
});

test("a caller that may start nothing gets the shared listing, and never causes one", async () => {
  const { state, run } = flaky();
  state.works = true;

  await run((models, _list, cached) =>
    Effect.gen(function* () {
      expect(yield* cached).toEqual([]);
      expect(state.asked).toBe(0);

      // Its empty answer is no failure: the next caller that may start one is served at once.
      expect(yield* models).toEqual(MODELS);
      expect(yield* cached).toEqual(MODELS);
      expect(state.asked).toBe(1);
    })
  );
});
