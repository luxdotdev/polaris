import { expect, test } from "bun:test";
import {
  Constellation,
  ConstellationSettings,
  HostId,
  RemoteWorkerAssignment,
  Task,
} from "@polaris/protocol";
import { EffectStepScheduler, SchedulerStalled } from "@polaris/protocol/tear-effect";
import { Context, Effect, Fiber, Layer, Queue } from "effect";
import { HOST, CID, LEAD, WS, AT, draft, task } from "../../engine/constellation.testing.ts";
import { removeTempDir } from "../../git/testing.ts";
import { newTempDir } from "../../platform/tempDir.testing.ts";
import { HostResources } from "../../resources/index.ts";
import { hasWorkerAdmission } from "../../resources/workerAdmission.ts";
import { EventStore } from "../../store/EventStore.ts";
import { McpTokens } from "../../mcp/index.ts";
import { ConstellationOwner } from "../runtime.ts";
import { TransferStorage } from "./storage.ts";
import { RemoteWorkers } from "./assignments.ts";
import { remoteWorkingAttemptsLayer } from "./remoteWorking.ts";

const assignment = RemoteWorkerAssignment.make({
  graph: Constellation.make({
    id: CID,
    hostId: HostId.make("owner"),
    workspaceId: WS,
    leadSessionId: LEAD,
    name: "remote",
    state: "running",
    revision: 1,
    settings: ConstellationSettings.make({}),
    tasks: [
      Task.make({
        id: task().id,
        title: task().title,
        brief: task().brief,
        deps: [],
        kind: "task",
        revision: 0,
        canceled: false,
      }),
    ],
    attempts: [draft()],
    pendingNotifications: [],
    createdAt: AT,
    updatedAt: AT,
  }),
  attemptId: draft().id,
  repoPath: "/tmp/work",
});

test("a start cancelled at any point leaves a retry that starts the worker", async () => {
  const root = newTempDir("rwcancel-", { short: true });

  const scheduler = new EffectStepScheduler({ maxOpsBeforeYield: 3, maxQuanta: 300_000 });

  try {
    await scheduler.runNow(
      Effect.scoped(
        Effect.gen(function* () {
          const runs = yield* Queue.unbounded<void>();

          const resources = HostResources.of({
            get: Effect.die("unused"),
            declare: () => Effect.die("unused"),
            remove: () => Effect.die("unused"),
            release: () => Effect.die("unused"),
            setWorkerCap: () => Effect.die("unused"),
            acquire: () => Effect.die("unused"),
            acquireWorker: () => Effect.void,
          });

          const context = yield* Layer.build(
            Layer.mergeAll(
              EventStore.layerSqlite(":memory:"),
              TransferStorage.layer(":memory:"),
              McpTokens.layer(`${root}/tokens.sqlite`),
              Layer.succeed(HostResources)(resources),
              Layer.succeed(ConstellationOwner)(HOST)
            )
          );

          const workerContext = yield* Layer.build(
            remoteWorkingAttemptsLayer({
              prepare: () => Effect.die("unused"),
              start: () => Queue.offer(runs, undefined).pipe(Effect.asVoid),
              resume: () => Queue.offer(runs, undefined).pipe(Effect.asVoid),
              failed: () => Effect.die("unexpected startup failure"),
            }).pipe(Layer.provide(Layer.succeedContext(context)))
          );

          const workers = Context.get(workerContext, RemoteWorkers);
          const store = Context.get(context, EventStore);
          yield* Context.get(context, TransferStorage).assign(assignment);
          let completed = false;

          // Advance the contender itself before cutting it at each scheduler quantum.
          for (let quanta = 0; !completed && quanta < 400; quanta++) {
            const fiber = scheduler.fork(workers.assigned(assignment));

            try {
              scheduler.pump(quanta);
            } catch (error) {
              if (!(error instanceof SchedulerStalled)) throw error;
            }

            completed = fiber.pollUnsafe() !== undefined;
            yield* Fiber.interrupt(fiber);
            yield* workers.assigned(assignment);

            yield* Queue.take(runs);
            expect(hasWorkerAdmission(store, draft().sessionId)).toBe(true);
            yield* workers.claimed(assignment.attemptId);
            yield* Queue.clear(runs);
          }

          expect(completed).toBe(true);
        })
      )
    );
  } finally {
    scheduler.teardown();
    removeTempDir(root);
  }
});
