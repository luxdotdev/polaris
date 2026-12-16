import { expect, test } from "bun:test";
import {
  CommandId,
  DomainEvent,
  PreparedWorktree,
  SessionId,
  TaskDefinition,
  TaskId,
  TaskSweep,
  WorkerPlacement,
} from "@polaris/protocol";
import { Effect, Layer, Result } from "effect";
import { HOST, LEAD, planned } from "../../engine/constellation.testing.ts";
import { decideSession } from "../../engine/session.ts";
import { makeFakeDriver } from "../../engine/testing.ts";
import { HarnessRegistry } from "../../services.ts";
import { EventStore } from "../../store/EventStore.ts";
import { patchSession } from "../../store/model.ts";
import { prepareSession } from "../composition/prepare.ts";
import { session } from "../delivery/testing.ts";
import { WorktreeSetupService } from "../setup/index.ts";

const EXISTING = SessionId.make("existing-session");

test.each([
  { worker: "SR-2", harness: "claude", model: "claude-sonnet-5-5" },
  { worker: "SR-1", harness: "codex", model: "gpt-6-sol" },
])(
  "$worker refuses an existing session on the wrong Model or without Daybreak",
  async ({ worker, harness, model }) => {
    const driver = makeFakeDriver("codex").driver;

    const registry = Layer.succeed(HarnessRegistry)({
      get: () => Effect.succeed(driver),
      all: Effect.succeed([driver]),
    });

    await Effect.runPromise(
      Effect.gen(function* () {
        const store = yield* EventStore;

        const graph = planned([
          new TaskDefinition({
            id: TaskId.make("SR"),
            title: "Security review",
            kind: "task",
            brief: "",
            sweep: TaskSweep.cases.Paired.make({
              scope: "apps/api",
              pairs: [
                { harness: "codex", model: "gpt-6-sol", daybreak: true },
                { harness: "claude", model: "claude-mythos-5-2" },
              ],
            }),
          }),
        ]).graph;

        const fork = (id: SessionId, harness: string, model: string) =>
          decideSession(undefined, {
            type: "session.fork",
            session: patchSession(session(id), { harness, model }),
          }).events;

        yield* store.commit({
          commandId: CommandId.make("seed"),
          decide: () =>
            Effect.succeed([
              ...fork(LEAD, "codex", "gpt-6.1-sol"),
              ...fork(EXISTING, harness, model),
              DomainEvent.cases.ConstellationStarted.make({
                constellationId: graph.id,
                revision: graph.revision,
                constellation: graph,
              }),
            ]),
        });

        const result = yield* Effect.result(
          prepareSession(
            {
              key: `dispatch:${worker}`,
              graph,
              task: graph.tasks.find((t) => t.id === worker)!,
              previous: null,
              placement: WorkerPlacement.cases.Existing.make({ sessionId: EXISTING }),
              worktree: new PreparedWorktree({
                repoPath: "/tmp/repo",
                worktree: "/tmp/repo.worker",
                branch: "worker",
                base: "base",
                managed: true,
                managedBranch: true,
              }),
            },
            HOST
          )
        );

        expect(Result.isFailure(result) ? result.failure.findings.map((f) => f.code) : []).toEqual([
          "E-SWEEP-PAIR",
        ]);
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            registry,
            WorktreeSetupService.layer.pipe(Layer.provideMerge(EventStore.layerSqlite(":memory:")))
          )
        )
      )
    );
  }
);
