import { expect, test } from "bun:test";
import {
  CommandId,
  ConstellationSettings,
  Workspace,
  DomainEvent,
  PlanOperation,
  PreparedWorktree,
  TurnId,
  WorkerPlacement,
  WorktreeSetup,
} from "@polaris/protocol";
import { Effect, Fiber, Layer } from "effect";
import {
  A,
  AT,
  C,
  CID,
  HOST,
  LEAD,
  WS,
  draft,
  planned,
  task,
} from "../../engine/constellation.testing.ts";
import { decideSession } from "../../engine/session.ts";
import { makeFakeDriver } from "../../engine/testing.ts";
import { HarnessRegistry } from "../../services.ts";
import { EventStore } from "../../store/EventStore.ts";
import { Constellations } from "../service.ts";
import { WORKER, finish, send, session, world } from "../delivery/testing.ts";
import { WorktreeSetupService } from "../setup/index.ts";
import { prepareSession } from "./prepare.ts";
import { startPendingAttempt } from "./workers.ts";
import { awaitSessionWait, observeSessionWaits } from "./sessionWait.testing.ts";

test("a Task dispatched to the Lead's own mid-Turn session sets up at its Turn boundary, not now", async () => {
  const prepared = await Effect.runPromise(
    Effect.gen(function* () {
      const store = yield* EventStore;
      const graph = planned().graph;
      yield* store.commit({
        commandId: CommandId.make("seed"),
        decide: () =>
          Effect.succeed([
            ...decideSession(undefined, { type: "session.fork", session: session(LEAD) }).events,
            DomainEvent.cases.ConstellationStarted.make({
              constellationId: graph.id,
              revision: graph.revision,
              constellation: graph,
            }),
          ]),
      });
      // The Lead is in the Turn that calls dispatch.
      yield* send(LEAD, "Dispatch A to yourself");

      return yield* prepareSession(
        {
          key: "self",
          graph,
          task: graph.tasks[0]!,
          previous: null,
          placement: WorkerPlacement.cases.Existing.make({ sessionId: LEAD }),
          worktreeSetup: WorktreeSetup.cases.Command.make({ command: "true" }),
          worktree: new PreparedWorktree({
            repoPath: "/tmp",
            worktree: "/tmp",
            branch: "polaris/A",
            base: "base",
            managed: false,
            managedBranch: false,
          }),
        },
        HOST
      );
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          Layer.succeed(HarnessRegistry)({
            get: () => Effect.succeed(makeFakeDriver("codex").driver),
            all: Effect.succeed([]),
          }),
          WorktreeSetupService.layer.pipe(Layer.provideMerge(EventStore.layerSqlite(":memory:")))
        )
      )
    )
  );

  expect(prepared.sessionId).toBe(LEAD);
  expect(prepared.startupSetup).toEqual({ command: "true", force: false });
});

/** The Lead, its worker and a planned, undispatched A. */
const seed = Effect.gen(function* () {
  const store = yield* EventStore;
  yield* store.commit({
    commandId: null,
    decide: () =>
      Effect.succeed([
        DomainEvent.cases.WorkspaceRegistered.make({
          workspace: new Workspace({
            id: WS,
            path: "/tmp",
            name: "test",
            isGitRepo: true,
            worktreeRoot: "/tmp/trees",
            hidden: false,
            registeredAt: AT,
          }),
        }),
        ...[LEAD, WORKER].map((id) =>
          DomainEvent.cases.SessionCreated.make({ session: session(id) })
        ),
      ]),
  });
  const graphs = yield* Constellations;
  yield* graphs.command(
    { kind: "user" },
    CommandId.make("plan"),
    C.Plan.make({
      constellationId: CID,
      start: {
        workspaceId: WS,
        name: "Build",
        leadSessionId: LEAD,
        settings: ConstellationSettings.make({}),
      },
      operations: [PlanOperation.cases.Add.make({ task: task(A) })],
    })
  );

  return graphs;
});

test("self-dispatch is accepted, says it starts when this Turn ends, and starts at that boundary", async () => {
  const w = world(":memory:", { attempt: draft(A, "self", LEAD) });

  await w.run(
    Effect.gen(function* () {
      const graphs = yield* seed;
      yield* send(LEAD, "Dispatch A to yourself");

      const result = yield* graphs.command(
        { kind: "session", sessionId: LEAD },
        CommandId.make("self"),
        C.Dispatch.make({
          constellationId: CID,
          tasks: [{ taskId: A, worker: WorkerPlacement.cases.Existing.make({ sessionId: LEAD }) }],
        })
      );

      expect(result.next).toContain(
        "A runs in your own session and starts when this Turn ends, with its brief as your next prompt. End your Turn now; don't dispatch it again."
      );
      const store = yield* EventStore;
      const graph = (yield* store.model).constellations.get(CID)!.graph;
      const attempt = graph.attempts.find((a) => a.taskId === A)!;
      expect(attempt.sessionId).toBe(LEAD);

      const receipt = CommandId.make(`${attempt.id}:start`);
      const waiting = yield* observeSessionWaits(store, LEAD, "startup");

      const startup = yield* startPendingAttempt(graph, attempt).pipe(
        Effect.provideService(EventStore, waiting.store),
        Effect.forkChild
      );

      yield* awaitSessionWait(waiting.after(), startup);
      expect(w.turns).toHaveLength(0);
      expect(w.retired).toHaveLength(0);
      expect(yield* store.hasCommandReceipt(receipt)).toBe(false);
      yield* finish(LEAD);
      expect(yield* Fiber.join(startup)).toBe(true);
      expect(yield* store.hasCommandReceipt(receipt)).toBe(true);
      expect(w.turns.map(({ id, sessionId }) => ({ id, sessionId }))).toEqual([
        { id: TurnId.make(`${attempt.id}:start`), sessionId: LEAD },
      ]);
    })
  );
});

test("a worker's dispatch result carries no self-dispatch line", async () => {
  const w = world(":memory:", { attempt: draft(A, "other", WORKER) });

  await w.run(
    Effect.gen(function* () {
      const graphs = yield* seed;

      const result = yield* graphs.command(
        { kind: "session", sessionId: LEAD },
        CommandId.make("other"),
        C.Dispatch.make({
          constellationId: CID,
          tasks: [
            { taskId: A, worker: WorkerPlacement.cases.Existing.make({ sessionId: WORKER }) },
          ],
        })
      );

      expect(result.next).not.toContain("your own session");
    })
  );
});
