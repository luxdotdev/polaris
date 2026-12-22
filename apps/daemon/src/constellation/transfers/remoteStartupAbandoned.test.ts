import { expect, test } from "bun:test";
import {
  CommandId,
  Constellation,
  ConstellationSettings,
  HostId,
  RemoteWorkerAssignment,
  Task,
} from "@polaris/protocol";
import { EffectStepScheduler } from "@polaris/protocol/tear-effect";
import { Context, Deferred, Effect, Layer, Queue, Struct } from "effect";
import { AT, CID, HOST, LEAD, WS, draft, task } from "../../engine/constellation.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { HostResources } from "../../resources/index.ts";
import { withWorkerAdmission } from "../../resources/workerAdmission.ts";
import { McpTokens } from "../../mcp/index.ts";
import { ConstellationOwner } from "../runtime.ts";
import { session } from "../delivery/testing.ts";
import { DomainEvent } from "@polaris/protocol";
import { StartupAbandoned } from "../composition/startupAbandoned.ts";
import { RemoteWorkers } from "./assignments.ts";
import { TransferStorage } from "./storage.ts";
import { remoteWorkingAttemptsLayer } from "./remoteWorking.ts";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";

for (const mode of ["start", "resume"] as const)
  test(`remote ${mode} abandonment preserves assignment and reacquires admission before input`, async () => {
    const root = newTempDir("remote-startup-failure-", { short: true });
    let held = 0;
    let failures = 0;
    const abandoned = Deferred.makeUnsafe<void>();
    const slots = Effect.runSync(Queue.unbounded<"acquired" | "released">());
    const scheduler = new EffectStepScheduler();

    let executions = 0;
    const attempt = draft();

    const assignment = RemoteWorkerAssignment.make({
      graph: Constellation.make({
        id: CID,
        hostId: HostId.make("owner"),
        workspaceId: WS,
        leadSessionId: LEAD,
        name: "remote failure",
        state: "running",
        revision: 1,
        settings: ConstellationSettings.make({}),
        tasks: [Task.make(Struct.assign(task(), { revision: 0, canceled: false }))],
        attempts: [attempt],
        pendingNotifications: [],
        createdAt: AT,
        updatedAt: AT,
      }),
      attemptId: attempt.id,

      repoPath: root,
    });

    const resources = HostResources.of({
      get: Effect.die("unused"),
      declare: () => Effect.die("unused"),
      remove: () => Effect.die("unused"),
      release: () => Effect.die("unused"),
      setWorkerCap: () => Effect.die("unused"),
      acquire: () => Effect.die("unused"),
      acquireWorker: () =>
        Effect.acquireRelease(
          Effect.sync(() => {
            held++;
          }).pipe(Effect.andThen(Queue.offer(slots, "acquired"))),
          () =>
            Effect.sync(() => {
              held--;
            }).pipe(Effect.andThen(Queue.offer(slots, "released")))
        ),
    });

    try {
      await scheduler.runNow(
        Effect.gen(function* () {
          const context = yield* Layer.build(
            Layer.mergeAll(
              EventStore.layerSqlite(`${root}/store.sqlite`),
              TransferStorage.layer(`${root}/transfers.sqlite`),
              McpTokens.layer(`${root}/tokens.sqlite`),
              Layer.succeed(HostResources)(resources),
              Layer.succeed(ConstellationOwner)(HOST)
            )
          );

          const store = Context.get(context, EventStore);
          const storage = Context.get(context, TransferStorage);
          yield* store.commit({
            commandId: null,
            decide: () =>
              Effect.succeed([
                DomainEvent.cases.SessionCreated.make({ session: session(attempt.sessionId) }),
              ]),
          });
          yield* storage.assign(assignment);

          const abandon = store
            .commit({
              internalReceipt: "startup",
              commandId: CommandId.make(`${attempt.id}:startup-failed`),
              decide: () => Effect.succeed([]),
            })
            .pipe(
              Effect.tap(() => Deferred.succeed(abandoned, undefined)),
              Effect.andThen(Effect.fail(new StartupAbandoned({ attemptId: attempt.id })))
            );

          const workerContext = yield* Layer.build(
            remoteWorkingAttemptsLayer({
              prepare: () => Effect.die("unused"),
              start: () => abandon,
              resume: () => abandon,
              failed: () =>
                Effect.sync(() => {
                  failures++;
                }),
            }).pipe(Layer.provide(Layer.succeedContext(context)))
          );

          const workers = Context.get(workerContext, RemoteWorkers);

          yield* mode === "resume" ? workers.resume(assignment) : workers.assigned(assignment);
          yield* Deferred.await(abandoned);
          expect(
            yield* store.hasCommandReceipt(CommandId.make(`${attempt.id}:startup-failed`))
          ).toBe(true);
          expect(yield* Queue.take(slots)).toBe("acquired");
          expect(yield* Queue.take(slots)).toBe("released");
          expect(held).toBe(0);

          for (let i = 0; i < 2; i++) {
            const user = yield* withWorkerAdmission(
              store,
              attempt.sessionId,
              Effect.sync(() => {
                expect(held).toBe(1);
                executions++;

                return "executed";
              })
            );

            expect(user).toBe("executed");
            expect(yield* Queue.take(slots)).toBe("acquired");
            expect(yield* Queue.take(slots)).toBe("released");
            expect(held).toBe(0);
          }

          expect(failures).toBe(0);
          expect(executions).toBe(2);
          expect(yield* storage.assignments).toEqual([assignment]);
        }).pipe(Effect.scoped)
      );
    } finally {
      scheduler.teardown();
      removeTempDir(root);
    }
  });
