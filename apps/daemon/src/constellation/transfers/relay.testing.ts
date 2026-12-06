/** Two fake Hosts, an owner and a worker, with one Task dispatched across them. */
import {
  Attempt,
  AttemptId,
  CommandId,
  DomainEvent,
  Workspace,
  PlanOperation,
  WorkerPlacement,
  RemoteWorkerAssignment,
  RemotePlacementRequest,
} from "@polaris/protocol";
import { expect } from "bun:test";
import { Effect, Fiber, Struct } from "effect";
import { fakeHost, connectFake, fixtureSession } from "./fakeHost.testing.ts";
import { newTempDir } from "../../platform/tempDir.testing.ts";
import { gitText } from "../../git/git.ts";
import { C, CID, LEAD, WS, AT, ctx, draft, task } from "../../engine/constellation.testing.ts";
import { decideConstellation } from "../../engine/constellation.ts";
import { prepareRemotePlacement } from "../../../../../packages/client/src/constellation/transfer.ts";

export const id = (name: string) => CommandId.make(name);

export const roots = () => ({
  owner: newTempDir("c1wo-", { short: true }),
  worker: newTempDir("c1ww-", { short: true }),
});

export const seed = Effect.fnUntraced(function* (
  owner: Effect.Success<ReturnType<typeof fakeHost>>,
  repo: string
) {
  yield* owner.store.commit({
    commandId: id("lead"),
    decide: () =>
      Effect.succeed([
        DomainEvent.cases.WorkspaceRegistered.make({
          workspace: Workspace.make({
            id: WS,
            path: repo,
            name: "relay",
            isGitRepo: true,
            worktreeRoot: `${repo}.worktrees`,
            hidden: false,
            registeredAt: AT,
          }),
        }),
        DomainEvent.cases.SessionCreated.make({ session: fixtureSession(repo) }),
      ]),
  });
  yield* owner.graphs.command(
    { kind: "user" },
    id("plan"),
    C.Plan.make({
      constellationId: CID,
      start: { name: "relay", workspaceId: WS, leadSessionId: LEAD },
      operations: [PlanOperation.cases.Add.make({ task: task() })],
    })
  );
});

export const commit = Effect.fnUntraced(function* (
  owner: Effect.Success<ReturnType<typeof fakeHost>>,
  commandId: string,
  command: import("@polaris/protocol").ConstellationCommand,
  attempts: ReadonlyArray<Attempt> = []
) {
  return yield* owner.store.commit({
    commandId: id(commandId),
    decide: (model) => {
      const decision = decideConstellation(
        model.constellations.get(CID),
        command,
        ctx({ hostId: owner.host.hostId, attempts, commanded: true })
      );

      return decision.rejection === null
        ? Effect.succeed(decision.events)
        : Effect.fail(decision.rejection);
    },
  });
});

export const graphOf = (owner: Effect.Success<ReturnType<typeof fakeHost>>) =>
  owner.store.model.pipe(Effect.map((model) => model.constellations.get(CID)!.graph));

export const prepare = Effect.fnUntraced(function* (
  owner: Effect.Success<ReturnType<typeof fakeHost>>,
  worker: Effect.Success<ReturnType<typeof fakeHost>>,
  repo: string
) {
  const ownerRpc = yield* connectFake(owner.server.socketPath);
  const workerRpc = yield* connectFake(worker.server.socketPath);
  const baseHead = yield* Effect.promise(() => gitText(repo, ["rev-parse", "HEAD"]));

  const request = RemotePlacementRequest.make({
    id: "dispatch:A",
    graph: yield* graphOf(owner),
    task: task(),
    worker: WorkerPlacement.cases.New.make({ hostId: worker.host.hostId }),
    sessionId: null,
    previous: null,
    baseHead,
  });

  const preparing = yield* owner.placements.request(request).pipe(Effect.forkChild);
  const attempt = yield* prepareRemotePlacement(ownerRpc, workerRpc, request);
  expect(yield* Fiber.join(preparing)).toEqual(attempt);
  yield* commit(owner, "dispatch", C.Dispatch.make({ constellationId: CID }), [attempt]);
  yield* worker.assignments.set(
    RemoteWorkerAssignment.make({
      graph: yield* graphOf(owner),
      attemptId: attempt.id,
      repoPath: attempt.worktree,
    })
  );

  return { ownerRpc, workerRpc, attempt };
});

export const workerHooks = (counts?: { starts: number }) => ({
  prepare: (
    request: RemotePlacementRequest,
    prepared: import("@polaris/protocol").PreparedWorktree
  ) =>
    Effect.promise(async () => {
      await gitText(prepared.worktree, ["config", "user.name", "Test"]);
      await gitText(prepared.worktree, ["config", "user.email", "test@example.com"]);
      await gitText(prepared.worktree, ["config", "commit.gpgsign", "false"]);

      return Attempt.make(
        Struct.assign(draft(), {
          id: AttemptId.make(request.id),
          hostId: request.worker.hostId,
          taskId: request.task.id,
          sessionId: request.sessionId ?? draft().sessionId,
          worktree: prepared.worktree,
          branch: prepared.branch,
          base: prepared.base,
        })
      );
    }),
  assigned: () =>
    Effect.sync(() => {
      if (counts !== undefined) counts.starts++;
    }),
  resume: () => Effect.void,
  claimed: () => Effect.void,
});
