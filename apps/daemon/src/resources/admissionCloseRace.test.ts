import { expect, test } from "bun:test";
import { SessionId } from "@polaris/protocol";
import { Cause, Effect, Exit, Fiber, Option, Predicate, Scheduler, Scope } from "effect";
import { EventStore } from "../store/EventStore.ts";
import {
  hasWorkerAdmission,
  registerWorkerAdmission,
  withWorkerAdmission,
} from "./workerAdmission.ts";

type Outcome = "published" | "closed" | "unexpected";

interface Point {
  /** Ops the registering fiber spends first, to land a budget yield inside registration. */
  readonly pad: number;
  /** Yields before the other fiber closes the scope. */
  readonly stagger: number;
}

/** Registers while another fiber closes the scope; reports what was left behind. */
const race = ({ pad, stagger }: Point) =>
  Effect.gen(function* () {
    const store = yield* EventStore;
    const sid = SessionId.make(`close-race-${pad}-${stagger}`);
    const outer = yield* Scope.Scope;
    const scope = yield* Scope.fork(outer);

    const registration = yield* Effect.forkChild(
      Effect.gen(function* () {
        for (let i = 0; i < pad; i++) yield* Effect.suspend(() => Effect.void);

        return yield* registerWorkerAdmission(
          store,
          sid,
          scope,
          Effect.void,
          Effect.succeed(false)
        );
      })
    );

    const closer = yield* Effect.forkChild(
      Effect.gen(function* () {
        for (let i = 0; i < stagger; i++) yield* Effect.yieldNow;
        yield* Scope.close(scope, Exit.void);
      })
    );

    const exit = yield* Fiber.await(registration);
    yield* Fiber.join(closer);

    const refusedClosed = Option.exists(Exit.findErrorOption(exit), (error) =>
      Predicate.isTagged(error, "WorkerAdmissionClosed")
    );

    const outcome: Outcome = Exit.isSuccess(exit)
      ? "published"
      : refusedClosed && !Cause.hasDies(exit.cause)
        ? "closed"
        : "unexpected";

    return {
      outcome,
      leftPublished: hasWorkerAdmission(store, sid),
      ran: yield* withWorkerAdmission(store, sid, Effect.succeed("ran")),
    };
  }).pipe(Effect.scoped);

const range = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => from + i);

// Small budgets yield every few ops; at the default, the pad walks its one yield through (ENG-1451).
const SWEEPS: ReadonlyArray<{ budget: number; points: ReadonlyArray<Point> }> = [
  ...[3, 4, 5, 8].map((budget) => ({
    budget,
    points: range(0, 60).map((stagger) => ({ pad: 0, stagger })),
  })),
  { budget: 2048, points: range(960, 1080).map((pad) => ({ pad, stagger: 0 })) },
];

for (const { budget, points } of SWEEPS)
  test(`a close at any yield of registration (budget ${budget}) leaves no admission behind`, async () => {
    const results = await Effect.runPromise(
      Effect.forEach(points, (point) =>
        race(point).pipe(
          Effect.provideService(Scheduler.MaxOpsBeforeYield, budget),
          Effect.timeout(2000),
          Effect.orDie
        )
      ).pipe(Effect.provide(EventStore.layerSqlite(":memory:")))
    );

    // Success may precede the close; either way, once it closed nothing is left to refuse input.
    const failures = results.flatMap((result, i) =>
      result.outcome === "unexpected" || result.leftPublished || result.ran !== "ran"
        ? [{ ...points[i], ...result }]
        : []
    );

    expect(failures).toEqual([]);
    // The sweep must reach both sides of the race, or it proves nothing about the window.
    expect(new Set(results.map((r) => r.outcome))).toEqual(new Set(["published", "closed"]));
  });
