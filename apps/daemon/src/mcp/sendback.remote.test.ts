import { newTempDir } from "../platform/tempDir.testing.ts";
import { claimInputOf } from "./tools/claimInput.testing.ts";
import { expect, test } from "bun:test";
import { renameSync } from "node:fs";
import { join } from "node:path";
import {
  Attempt,
  AttemptId,
  Claim,
  CommandId,
  DomainEvent,
  PlanOperation,
  Workspace,
  type RemoteWorkerAssignment,
  type Turn,
} from "@polaris/protocol";
import { Context, Deferred, Effect, Layer, Predicate, Struct } from "effect";
import { CID, LEAD, WS, AT, C, ctx, draft, report, task } from "../engine/constellation.testing.ts";
import { decideConstellation } from "../engine/constellation.ts";
import { EventStore } from "../store/EventStore.ts";
import { HostResources } from "../resources/index.ts";
import { McpTokens } from "./tokens.ts";
import { McpBinding } from "./binding.ts";
import { FriendlyReview } from "./tools/inputs.ts";
import { callSendbackTool } from "./sendback.tools.testing.ts";
import { ConstellationOwner } from "../constellation/runtime.ts";
import { ConstellationSessionEffects } from "../constellation/delivery/inputs.ts";
import { finish, session, send, signal } from "../constellation/delivery/testing.ts";
import { WorktreeSetupService } from "../constellation/setup/index.ts";
import { startAttempt, startPendingAttempt } from "../constellation/composition/workers.ts";
import { remoteWorkingAttemptsLayer } from "../constellation/transfers/remoteWorking.ts";
import { RemoteWorkers, type RemoteWorkerHooks } from "../constellation/transfers/assignments.ts";
import { TransferStorage } from "../constellation/transfers/storage.ts";
import { ConstellationOutbox } from "../constellation/transfers/outbox.ts";
import { withRemoteWorkerCommands } from "../constellation/transfers/commands.ts";
import {
  fakeHost,
  connectFake,
  fixtureSession,
} from "../constellation/transfers/fakeHost.testing.ts";
import { makeRepo, removeTempDir } from "../git/testing.ts";
import { gitText } from "../git/git.ts";
import {
  mirrorRemoteAssignments,
  relayOutboxPacket,
} from "../../../../packages/client/src/constellation/transfer.ts";
import { DIGEST_UNAVAILABLE } from "../constellation/delivery/logbook.ts";

interface WorkerBridge {
  hooks?: RemoteWorkerHooks;
}

type Host = Effect.Success<ReturnType<typeof fakeHost>>;

const mount = Effect.fnUntraced(function* (
  host: Host,
  root: string,
  onTurn: (t: Turn) => Effect.Effect<void>,
  onResume: () => Effect.Effect<void>
) {
  const resources = HostResources.of({
    get: Effect.die("unused"),
    declare: () => Effect.die("unused"),
    remove: () => Effect.die("unused"),
    release: () => Effect.die("unused"),

    setWorkerCap: () => Effect.die("unused"),
    acquire: () => Effect.die("unused"),
    acquireWorker: () => Effect.void,
  });

  const effects = ConstellationSessionEffects.of({
    runTurn: onTurn,
    canSteer: () => Effect.succeed(false),

    steer: () => Effect.die("unused"),
    retire: () => Effect.void,
    interrupt: () => Effect.die("unused"),
  });

  const context = yield* Layer.build(
    remoteWorkingAttemptsLayer({
      prepare: () => Effect.die("unused"),
      start: (assignment) =>
        startAttempt(
          assignment.graph,
          assignment.graph.attempts.find((a) => a.id === assignment.attemptId)!
        ),
      resume: (assignment) =>
        startPendingAttempt(
          assignment.graph,
          assignment.graph.attempts.find((a) => a.id === assignment.attemptId)!
        ).pipe(Effect.andThen(onResume())),
      failed: () => Effect.die("unexpected remote startup failure"),
    }).pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(EventStore)(host.store),
          WorktreeSetupService.layer.pipe(Layer.provide(Layer.succeed(EventStore)(host.store))),
          Layer.succeed(TransferStorage)(host.storage),
          Layer.succeed(ConstellationOwner)(host.host.hostId),
          Layer.succeed(HostResources)(resources),
          Layer.succeed(ConstellationSessionEffects)(effects),
          McpTokens.layer(join(root, "tokens.sqlite"))
        )
      )
    )
  );

  return Context.get(context, RemoteWorkers);
});

const graphOf = (host: Host) =>
  host.store.model.pipe(Effect.map((m) => m.constellations.get(CID)!.graph));

const commitAttempt = (host: Host, attempt: Attempt) =>
  host.store.commit({
    commandId: CommandId.make("dispatch"),
    decide: (model) => {
      const decision = decideConstellation(
        model.constellations.get(CID),

        C.Dispatch.make({ constellationId: CID }),
        ctx({ hostId: host.host.hostId, attempts: [attempt] })
      );

      expect(decision.rejection).toBeNull();

      return Effect.succeed(decision.events);
    },
  });

const PHASE_TIMEOUT_MS = 30_000;

const hangGuard = (phase: string) =>
  Effect.timeoutOrElse({
    duration: PHASE_TIMEOUT_MS,
    orElse: () =>
      Effect.die(new Error(`SendBack timed out after ${PHASE_TIMEOUT_MS} ms: ${phase}`)),
  });

test("remote MCP SendBack feedback survives outbox relay and worker restart before delivery; resume ignores evicted first Turn", async () => {
  const ownerRoot = newTempDir("sendback-owner-", { short: true });
  const workerRoot = newTempDir("sendback-remote-", { short: true });
  const repo = await makeRepo();
  const reason = 'Keep "both tests".\n\nRemote Unicode λ feedback stays verbatim.  ';
  let pending: RemoteWorkerAssignment | undefined;

  try {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const worker = yield* fakeHost(workerRoot);
          const branch = yield* Effect.promise(() => gitText(repo, ["branch", "--show-current"]));
          const head = yield* Effect.promise(() => gitText(repo, ["rev-parse", "HEAD"]));

          const initial = Attempt.make(
            Struct.assign(draft(), {
              hostId: worker.host.hostId,
              worktree: repo,

              branch,
              base: head,
            })
          );

          const retry = Attempt.make(
            Struct.assign(initial, { id: AttemptId.make("remote-retry") })
          );

          const owner = yield* fakeHost(ownerRoot, {
            runtime: {
              prepare: () =>
                Effect.succeed({
                  attempts: [retry],
                  newLeadSessionId: null,
                  claimProbe: null,
                  recordedChecks: [],
                }),

              afterCommit: () => Effect.void,
              resumeWorking: () => Effect.void,
            },
          });

          yield* owner.store.commit({
            commandId: null,
            decide: () =>
              Effect.succeed([
                DomainEvent.cases.WorkspaceRegistered.make({
                  workspace: Workspace.make({
                    id: WS,
                    path: repo,
                    name: "remote",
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
            CommandId.make("plan"),
            C.Plan.make({
              constellationId: CID,
              start: { name: "remote", workspaceId: WS, leadSessionId: LEAD },
              operations: [PlanOperation.cases.Add.make({ task: task() })],
            })
          );
          yield* commitAttempt(owner, initial);
          yield* worker.store.commit({
            commandId: null,
            decide: () =>
              Effect.succeed([
                DomainEvent.cases.SessionCreated.make({ session: session(initial.sessionId) }),
              ]),
          });
          const ownerRpc = yield* connectFake(owner.server.socketPath);
          const workerRpc = yield* connectFake(worker.server.socketPath);
          yield* mirrorRemoteAssignments(yield* graphOf(owner), workerRpc, ownerRpc);

          const commands = yield* withRemoteWorkerCommands(worker.graphs).pipe(
            Effect.provideService(TransferStorage, worker.storage),
            Effect.provideService(ConstellationOutbox, worker.outbox)
          );

          yield* Effect.promise(() =>
            callSendbackTool(
              McpBinding.cases.Worker.make({
                sessionId: initial.sessionId,
                constellationId: CID,
                attemptId: initial.id,
              }),
              commands,
              "claim",
              // The worker's Host expands the short head before it queues the Claim.
              { ...claimInputOf(report(branch, head)), head: head.slice(0, 7) }
            )
          );
          const packet = (yield* worker.storage.packets)[0]!;

          // A retry of the queued Claim matches it without git: here git can't read the worktree.
          const stored = packet.entry.command;

          if (!Predicate.isTagged(stored, "WorkerClaim")) throw new Error("No queued Claim");
          const gitDir = join(initial.worktree, ".git");
          const hiddenGitDir = join(initial.worktree, ".git-away");
          yield* Effect.acquireUseRelease(
            Effect.sync(() => renameSync(gitDir, hiddenGitDir)),
            () =>
              worker.outbox.enqueue(
                { kind: "session", sessionId: initial.sessionId },
                CommandId.make(packet.entry.id.slice(packet.entry.id.indexOf(":") + 1)),
                C.WorkerClaim.make({
                  ...stored,
                  claim: Claim.make(Struct.assign(stored.claim, { head: head.slice(0, 7) })),
                })
              ),
            () => Effect.sync(() => renameSync(hiddenGitDir, gitDir))
          );
          expect(yield* worker.storage.packets).toHaveLength(1);
          yield* relayOutboxPacket(workerRpc, ownerRpc, packet);
          expect(yield* worker.storage.packets).toEqual([]);
          expect((yield* graphOf(owner)).attempts[0]?.claim?.head).toBe(head);

          // The worker's Host can't read or write the owner's Logbook yet (ENG-1029): it says so.
          for (const [name, input] of [
            ["logbook_read", { task: "A" }],
            ["logbook_note", { text: "Remote note." }],
          ] as const) {
            const refusal = yield* Effect.promise(() =>
              callSendbackTool(
                McpBinding.cases.Worker.make({
                  sessionId: initial.sessionId,
                  constellationId: CID,
                  attemptId: initial.id,
                }),
                commands,
                name,
                input,
                true
              )
            );

            expect(refusal).toContain(
              "E-NOT-HERE: The Logbook isn't available to workers on another Host yet"
            );
          }

          expect(yield* worker.storage.packets).toEqual([]);
          const previous = (yield* graphOf(owner)).attempts[0]!;
          yield* Effect.promise(() =>
            callSendbackTool(
              McpBinding.cases.Lead.make({ sessionId: LEAD, constellationId: CID }),
              owner.graphs,
              "review",
              {
                task: "A",
                revision: previous.revision,
                action: FriendlyReview.cases.SendBack.make({
                  reason,
                  worker: { session: initial.sessionId },
                  mergeConflictBase: head,
                }),
              }
            )
          );
          yield* mirrorRemoteAssignments(yield* graphOf(owner), workerRpc, ownerRpc);
          pending = (yield* worker.storage.assignments).find((a) => a.attemptId === retry.id)!;
          expect(pending.graph.attempts[0]!.rejectionReason).toBe(reason);
          expect((yield* worker.store.model).sessions.get(initial.sessionId)!.turns).toHaveLength(
            0
          );
        })
      ).pipe(hangGuard("relay the Claim and mirror the SendBack assignment"))
    );

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const bridge: WorkerBridge = {};

          const worker = yield* fakeHost(workerRoot, {
            workers: {
              prepare: () => Effect.die("unused"),
              assigned: (a) => bridge.hooks!.assigned(a),

              resume: (a) => bridge.hooks!.resume(a),
              claimed: (id) => bridge.hooks!.claimed(id),
            },
          });

          const delivered = yield* Deferred.make<Turn>();
          const resumed = yield* Deferred.make<void>();
          bridge.hooks = yield* mount(
            worker,
            workerRoot,
            (turn) => Deferred.succeed(delivered, turn).pipe(Effect.asVoid),
            () => Deferred.succeed(resumed, undefined).pipe(Effect.asVoid)
          );
          yield* worker.assignments.resumeWorking();
          const turn = yield* Deferred.await(delivered);
          yield* Deferred.await(resumed);
          expect(turn.prompt).toContain(`Review feedback:\n${reason}`);
          // The worker's Host holds no Logbook, so the digest says it couldn't be read.
          expect(turn.prompt).toEndWith(`\n\n${DIGEST_UNAVAILABLE}`);
          expect(turn.prompt).toContain(JSON.stringify(pending!.graph.attempts[0]!.claim));

          expect(turn.prompt).toStartWith(
            `Merge conflict: merge ${pending!.graph.attempts[0]!.base} into your branch first`
          );
          expect((yield* worker.store.model).constellations.size).toBe(0);

          for (let i = 0; i < 34; i++) {
            yield* finish(turn.sessionId).pipe(Effect.provideService(EventStore, worker.store));
            yield* send(turn.sessionId).pipe(Effect.provideService(EventStore, worker.store));
          }

          expect(
            (yield* worker.store.model).sessions
              .get(turn.sessionId)!
              .turns.some((t) => t.id === turn.id)
          ).toBe(false);
        })
      ).pipe(hangGuard("deliver feedback after restart and evict the startup Turn"))
    );

    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const bridge: WorkerBridge = {};

          const worker = yield* fakeHost(workerRoot, {
            workers: {
              prepare: () => Effect.die("unused"),
              assigned: (a) => bridge.hooks!.assigned(a),

              resume: (a) => bridge.hooks!.resume(a),
              claimed: (id) => bridge.hooks!.claimed(id),
            },
          });

          yield* signal(pending!.graph.attempts.at(-1)!.sessionId, {
            type: "daemon.recover",
            cause: "restart",
            at: AT,
          }).pipe(Effect.provideService(EventStore, worker.store));
          expect(
            (yield* worker.store.model).sessions.get(pending!.graph.attempts.at(-1)!.sessionId)!
              .session.state
          ).toBe("needs-you");

          const resumed = yield* Deferred.make<void>();
          bridge.hooks = yield* mount(
            worker,
            workerRoot,
            () => Effect.die("startup must not repeat"),

            () => Deferred.succeed(resumed, undefined).pipe(Effect.asVoid)
          );
          yield* worker.assignments.resumeWorking();
          yield* Deferred.await(resumed);

          const turns = yield* worker.store.readTurns({
            sessionId: pending!.graph.attempts.at(-1)!.sessionId,
            beforeIndex: null,
            limit: null,
          });

          expect(turns.filter((t) => t.id === "remote-retry:start")).toHaveLength(1);
        })
      ).pipe(hangGuard("resume after eviction without replaying the startup Turn"))
    );
  } finally {
    removeTempDir(ownerRoot);
    removeTempDir(workerRoot);
    removeTempDir(repo);
  }
}, 120_000);
