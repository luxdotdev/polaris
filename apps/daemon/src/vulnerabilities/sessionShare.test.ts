/** V-402 (ENG-1643): one session can't fill a book and stop everyone else's Sweeps. */
import { describe, expect, test } from "bun:test";
import { SweepCoverage, VulnerabilityRefused } from "@polaris/protocol";
import { Effect, Result } from "effect";
import { EventStore } from "../store/EventStore.ts";
import { VulnerabilityCommand } from "./commands.ts";
import { LIST_BUDGET_BYTES, measureList } from "./listSize.ts";
import {
  as,
  FINDER,
  finish,
  FIXER,
  HOME,
  layerAt,
  record,
  seed,
  start,
} from "./service.testing.ts";
import { Vulnerabilities } from "./service.ts";
import { SESSION_SHARE_BYTES, sessionShare } from "./sessionShare.ts";

const lines = (tag: string) =>
  Array.from({ length: 16 }, (_, n) => `${tag}${n}`.padEnd(500, "\u0001"));

const FULL = VulnerabilityCommand.FinishSweep({
  coverage: new SweepCoverage({ clean: lines("c"), notChecked: lines("n") }),
  noLongerFinds: [],
});

const BARE = VulnerabilityCommand.FinishSweep({
  coverage: new SweepCoverage({ clean: [], notChecked: [] }),
  noLongerFinds: [],
});

const bookOf = Effect.flatMap(EventStore, (store) =>
  Effect.map(store.model, (model) => model.vulnerabilities!.get(HOME)!)
);

/** FINDER sweeps with the largest coverage until a finish is refused; its Sweep still runs. */
const hogged = Effect.gen(function* () {
  yield* seed;

  while (true) {
    yield* start(FINDER);
    const finished = yield* Effect.result(as(FINDER, FULL));

    if (Result.isFailure(finished)) return finished.failure;
  }
});

const run = <A, E>(program: Effect.Effect<A, E, EventStore | Vulnerabilities>) =>
  Effect.runPromise(program.pipe(Effect.provide(layerAt(":memory:"))));

describe("a session that sweeps until it is refused", () => {
  test(
    "is stopped at its share, with room left for another session's Sweep",
    () =>
      run(
        Effect.gen(function* () {
          const refused = yield* hogged;
          const book = yield* bookOf;

          expect(refused).toBeInstanceOf(VulnerabilityRefused);
          expect(refused).toMatchObject({ code: "E-TOO-LARGE" });
          expect(String(refused)).toContain("this session's Sweeps and records");
          expect(sessionShare(book, FINDER)).toBeLessThanOrEqual(SESSION_SHARE_BYTES);
          expect(measureList(book).bytes).toBeLessThan(LIST_BUDGET_BYTES * 0.6);

          yield* start(FIXER);
          yield* record(FIXER, "Found by another session");
          yield* finish(FIXER);
          expect(sessionShare(yield* bookOf, FIXER)).toBeGreaterThan(0);
        })
      ),
    30_000
  );

  test(
    "still ends its running Sweep bare",
    () =>
      run(
        Effect.gen(function* () {
          yield* hogged;
          yield* as(FINDER, BARE);

          const sweeps = [...(yield* bookOf).sweeps.values()];

          expect(sweeps.filter((sweep) => sweep.endedAt === null)).toEqual([]);
        })
      ),
    30_000
  );
});
