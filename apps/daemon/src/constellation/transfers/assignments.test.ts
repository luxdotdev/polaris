import { expect, test } from "bun:test";
import {
  Attempt,
  Constellation,
  ConstellationId,
  DomainEvent,
  HostId,
  RemoteWorkerAssignment,
} from "@polaris/protocol";
import { Deferred, Effect, Fiber, Layer, Struct } from "effect";
import { place, prepared } from "../cleanup/repo.testing.ts";
import { A, CID, dispatched, draft, HOST, planned } from "../../engine/constellation.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { ConstellationOwner } from "../runtime.ts";
import { ConstellationWorktrees } from "../worktrees.ts";
import { RemoteAssignments, RemoteWorkers } from "./assignments.ts";
import { TransferStorage } from "./storage.ts";

const OWNER = HostId.make("owner");

const FORGER = HostId.make("forger");

const assignment = (options: {
  readonly attempt: string;
  readonly graph?: ConstellationId;
  readonly owner?: HostId;
  readonly revision?: number;
  readonly state?: Constellation["state"];
}) => {
  const attempt = draft(undefined, options.attempt);

  return RemoteWorkerAssignment.make({
    graph: Constellation.make(
      Struct.assign(dispatched().graph, {
        id: options.graph ?? CID,
        hostId: options.owner ?? OWNER,
        revision: options.revision ?? 1,
        state: options.state ?? ("running" as const),
        attempts: [Attempt.make(Struct.assign(attempt, { hostId: HOST }))],
      })
    ),
    attemptId: attempt.id,
    repoPath: "/repo",
  });
};

/** The placement a cleanup finds for `attempt` of Constellation `graph`. */
const placed = (attempt: string, graph = CID) =>
  place(graph, prepared("/repo", `/tmp/${attempt}`, `polaris/${A}`), A);

const run = <A, E>(
  cleanup: Effect.Effect<void>,
  assigned: Array<string>,
  effect: Effect.Effect<A, E, RemoteAssignments | TransferStorage | EventStore>
) =>
  Effect.runPromise(
    effect.pipe(
      Effect.provide(
        RemoteAssignments.layer.pipe(
          Layer.provideMerge(
            Layer.mergeAll(
              TransferStorage.layer(":memory:"),
              EventStore.layerSqlite(":memory:"),
              Layer.succeed(ConstellationOwner)(HOST),
              Layer.mock(ConstellationWorktrees)({
                cleanup: () => cleanup.pipe(Effect.as([])),
              }),
              Layer.succeed(RemoteWorkers)({
                prepare: () => Effect.die("unused"),
                assigned: (value) => Effect.sync(() => void assigned.push(value.attemptId)),
                claimed: () => Effect.void,
                resume: () => Effect.void,
              })
            )
          )
        )
      )
    )
  );

test.each([
  { name: "a new Attempt", attempt: "a2" },
  { name: "the same Attempt", attempt: "a1" },
])(
  "$name from another owner Host is refused before it is stored, started or cleaned (V-8)",
  async ({ attempt }) => {
    const assigned: Array<string> = [];
    let cleaned = 0;

    await run(
      Effect.sync(() => void cleaned++),
      assigned,
      Effect.gen(function* () {
        const assignments = yield* RemoteAssignments;
        yield* placed(attempt);
        yield* assignments.set(assignment({ attempt: "a1" }));

        const refused = yield* Effect.flip(
          assignments.set(assignment({ attempt, owner: FORGER, revision: 2, state: "archived" }))
        );

        expect(refused.code).toBe("E-ASSIGNMENT");
        expect((yield* (yield* TransferStorage).assignments).map((a) => a.graph.hostId)).toEqual([
          OWNER,
        ]);
      })
    );

    expect(assigned).toEqual(["a1"]);
    expect(cleaned).toBe(0);
  }
);

test("an assignment under the id of a Constellation this Host owns is refused (V-8)", async () => {
  const assigned: Array<string> = [];

  await run(
    Effect.void,
    assigned,
    Effect.gen(function* () {
      yield* (yield* EventStore).commit({
        commandId: null,
        decide: () =>
          Effect.succeed([
            DomainEvent.cases.ConstellationStarted.make({
              constellationId: CID,
              revision: 0,
              constellation: planned().graph,
            }),
          ]),
      });

      const refused = yield* Effect.flip(
        (yield* RemoteAssignments).set(assignment({ attempt: "a1", owner: FORGER, revision: 99 }))
      );

      expect(refused.code).toBe("E-ASSIGNMENT");
      expect(yield* (yield* TransferStorage).assignments).toEqual([]);
    })
  );

  expect(assigned).toEqual([]);
});

test("a cleanup that hangs holds up no other assignment (V-5)", async () => {
  const assigned: Array<string> = [];
  const started = Deferred.makeUnsafe<void>();

  await run(
    Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never)),
    assigned,
    Effect.gen(function* () {
      const assignments = yield* RemoteAssignments;
      yield* placed("a1");

      const hung = yield* Effect.forkChild(
        assignments.set(assignment({ attempt: "a1", state: "archived" }))
      );

      yield* Deferred.await(started);
      yield* assignments.set(assignment({ attempt: "b1", graph: ConstellationId.make("c2") }));
      yield* Fiber.interrupt(hung);
    })
  );

  expect(assigned).toEqual(["a1", "b1"]);
});
