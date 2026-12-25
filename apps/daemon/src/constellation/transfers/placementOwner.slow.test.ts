import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import {
  Attempt,
  Constellation,
  HostId,
  PreparedWorktree,
  RemotePlacementRequest,
  RemoteWorkerAssignment,
  WorkerPlacement,
} from "@polaris/protocol";
import { Effect, Struct } from "effect";
import { mirrorRemoteAssignments } from "../../../../../packages/client/src/constellation/transfer.ts";
import { task } from "../../engine/constellation.testing.ts";
import { makeRepo, removeTempDir } from "../../git/testing.ts";
import { newTempDir } from "../../platform/tempDir.testing.ts";
import { connectFake, fakeHost } from "./fakeHost.testing.ts";
import { graphOf, prepare, roots, seed, workerHooks } from "./relay.testing.ts";

/** `graph` as archived with its Attempt accepted, a revision later: a worker Host cleans it up. */
const archived = (graph: Constellation) =>
  Constellation.make(
    Struct.assign(graph, {
      state: "archived" as const,
      revision: graph.revision + 1,
      attempts: graph.attempts.map((a) =>
        Attempt.make(Struct.assign(a, { state: "accepted" as const, revision: a.revision + 1 }))
      ),
    })
  );

test("a worker Host keeps a Constellation's first owner Host across a restart, for assignments, placements and bases (V-8)", async () => {
  const paths = roots();
  const repo = await makeRepo();
  let placed = 0;

  try {
    const { graph: first, attempt } = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const owner = yield* fakeHost(paths.owner);
          const worker = yield* fakeHost(paths.worker, { workers: workerHooks() });
          yield* seed(owner, repo);
          const { attempt } = yield* prepare(owner, worker, repo);

          return { graph: yield* graphOf(owner), attempt };
        })
      )
    );

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const worker = yield* fakeHost(paths.worker, {
            workers: {
              ...workerHooks(),
              prepare: () => Effect.sync(() => void placed++).pipe(Effect.as(attempt)),
            },
          });

          const { client } = yield* connectFake(worker.server.socketPath);

          const graph = Constellation.make(
            Struct.assign(first, { hostId: HostId.make("another-owner") })
          );

          const request = RemotePlacementRequest.make({
            id: "dispatch:again",
            graph,
            task: task(),
            worker: WorkerPlacement.cases.New.make({ hostId: worker.host.hostId }),
            sessionId: null,
            previous: null,
            baseHead: attempt.base,
          });

          const refused = [
            yield* Effect.flip(
              client["constellation.assignment.set"]({
                assignment: RemoteWorkerAssignment.make({
                  graph: archived(graph),
                  attemptId: attempt.id,
                  repoPath: attempt.worktree,
                }),
              })
            ),
            yield* Effect.flip(client["constellation.repository.prepare"]({ request })),
            yield* Effect.flip(
              client["constellation.base.import"]({
                graph,
                repoPath: attempt.worktree,
                head: attempt.base,
                ref: "refs/heads/main",
                branch: "main",
                origin: null,
                blobId: null,
              })
            ),
            yield* Effect.flip(
              client["constellation.worker.prepare"]({
                request,
                prepared: PreparedWorktree.make({
                  repoPath: attempt.worktree,
                  worktree: attempt.worktree,
                  branch: attempt.branch,
                  base: attempt.base,
                  managed: true,
                  managedBranch: true,
                }),
              })
            ),
          ];

          expect(refused).toMatchObject(refused.map(() => ({ code: "E-ASSIGNMENT" })));
          expect(placed).toBe(0);
          expect((yield* worker.storage.assignments).map((a) => a.graph.hostId)).toEqual([
            first.hostId,
          ]);
          expect(existsSync(attempt.worktree)).toBe(true);
        })
      )
    );
  } finally {
    removeTempDir(paths.owner);
    removeTempDir(paths.worker);
    removeTempDir(repo);
  }
}, 60_000);

test("a graph reaches a worker Host's cleanup only from the owner Host it names (V-8)", async () => {
  const paths = roots();
  const otherRoot = newTempDir("c1wx-", { short: true });
  const repo = await makeRepo();

  try {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const owner = yield* fakeHost(paths.owner);
          const other = yield* fakeHost(otherRoot);
          const worker = yield* fakeHost(paths.worker, { workers: workerHooks() });
          yield* seed(owner, repo);
          yield* seed(other, repo);
          const { ownerRpc, workerRpc, attempt } = yield* prepare(owner, worker, repo);
          const otherRpc = yield* connectFake(other.server.socketPath);
          const graph = archived(yield* graphOf(owner));

          yield* Effect.exit(mirrorRemoteAssignments(graph, workerRpc, otherRpc));
          expect(existsSync(attempt.worktree)).toBe(true);
          expect((yield* worker.storage.assignments)[0]?.graph.state).toBe("running");

          yield* mirrorRemoteAssignments(graph, workerRpc, ownerRpc);
          expect(existsSync(attempt.worktree)).toBe(false);
        })
      )
    );
  } finally {
    removeTempDir(paths.owner);
    removeTempDir(paths.worker);
    removeTempDir(otherRoot);
    removeTempDir(repo);
  }
}, 60_000);
