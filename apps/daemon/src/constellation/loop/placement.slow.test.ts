/** A count Loop reads this Host's Vulnerabilities, so its Tasks stay on this Host (ENG-1350). */
import { expect, test } from "bun:test";
import {
  CommandId,
  CountSource,
  ExitCondition,
  HostId,
  Loop,
  type Loop as LoopRecord,
  TaskDefinition,
  type TaskId,
  WorkerPlacement,
} from "@polaris/protocol";
import { Effect, Layer, Stream, Struct } from "effect";
import { decideSession } from "../../engine/session.ts";
import { A, C, CID, draft, LEAD, planned, task } from "../../engine/constellation.testing.ts";
import { makeRepo, removeTempDirSettled } from "../../git/testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { patchSession } from "../../store/model.ts";
import { session } from "../delivery/testing.ts";
import { prepareWorkerAttempts } from "../transfers/prepareWorkers.ts";
import { RemotePlacements } from "../transfers/placements.ts";
import { TransferStorage } from "../transfers/storage.ts";
import { ConstellationWorktrees } from "../worktrees.ts";
import { C1, L } from "./loop.testing.ts";

const AWAY = HostId.make("other-host");

const COUNT = ExitCondition.cases.Count.make({
  of: CountSource.cases.OpenVulnerabilities.make({ severity: "medium" }),
  atMost: 0,
});

const CHECKS = ExitCondition.cases.Checks.make({});

interface Case {
  readonly until: ExitCondition;
  readonly taskId: TaskId;
  readonly status: LoopRecord["status"];
}

/** Dispatches `taskId` to another Host: "placed" there, or the refusal's codes. */
const dispatchAway = async ({ until, taskId, status }: Case) => {
  const root = await makeRepo();

  const record = planned([
    new TaskDefinition({ id: L, title: "L", brief: "", kind: "task", loop: { until, cap: 3 } }),
    new TaskDefinition({ id: C1, title: "C1", brief: "Fix", kind: "task", parent: L }),
    task(A),
  ]);

  const graph = Struct.assign(record.graph, {
    loops: record.graph.loops.map((loop) => Loop.make(Struct.assign(loop, { status }))),
  });

  try {
    return await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* EventStore;
        yield* store
          .commit({
            commandId: null,
            decide: () =>
              Effect.succeed(
                decideSession(undefined, {
                  type: "session.fork",
                  session: patchSession(session(LEAD), { cwd: root }),
                }).events
              ),
          })
          .pipe(Effect.orDie);

        return yield* prepareWorkerAttempts(
          C.Dispatch.make({
            constellationId: CID,
            tasks: [{ taskId, worker: WorkerPlacement.cases.New.make({ hostId: AWAY }) }],
          }),
          { ...(yield* store.model), constellations: new Map([[CID, { ...record, graph }]]) },
          CommandId.make("dispatch"),
          {
            defaultWorker: () => WorkerPlacement.cases.New.make({ hostId: AWAY }),
            prepareSession: () => Effect.die("nothing is placed on this Host"),
          }
        ).pipe(
          Effect.as("placed"),
          Effect.catchTag("ConstellationRejected", (refused) =>
            Effect.succeed(refused.findings.map((f) => f.code).join())
          )
        );
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            ConstellationWorktrees.layer,
            Layer.succeed(RemotePlacements)({
              request: (request) => Effect.succeed(draft(request.task.id, "far")),
              resolve: () => Effect.void,
              watch: Stream.empty,
            })
          ).pipe(
            Layer.provideMerge(TransferStorage.layer(":memory:")),
            Layer.provideMerge(EventStore.layerSqlite(":memory:"))
          )
        )
      )
    );
  } finally {
    await removeTempDirSettled(root);
  }
};

test.each([
  ["a Task under a count Loop", { until: COUNT, taskId: C1, status: "running" }, "E-LOOP-HOST"],
  ["a Task under an ended count Loop", { until: COUNT, taskId: C1, status: "ended" }, "placed"],
  ["a Task under a checks Loop", { until: CHECKS, taskId: C1, status: "running" }, "placed"],
  ["a Task outside the count Loop", { until: COUNT, taskId: A, status: "running" }, "placed"],
] satisfies ReadonlyArray<readonly [string, Case, string]>)(
  "%s dispatched to another Host",
  async (_name, input, outcome) => {
    expect(await dispatchAway(input)).toBe(outcome);
  }
);
