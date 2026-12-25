import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  closeSync,
  constants,
  existsSync,
  mkdirSync,
  openSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  AgentSession,
  Attempt,
  AttemptId,
  CommandId,
  ConstellationId,
  type ConstellationResult,
  ConstellationSettings,
  ConstellationTransferError,
  DomainEvent,
  PlanOperation,
  type PreparedWorktree,
  ReviewAction,
  SessionId,
  SetConstellationStateAction,
  TaskDefinition,
  TaskId,
  Workspace,
  Worktree,
  WorktreeRequest,
} from "@polaris/protocol";
import { Deferred, Effect, Fiber, Layer, Schema, Struct } from "effect";
import { AT, C, CID, draft, HOST, LEAD, report, WS } from "../../engine/constellation.testing.ts";
import { worktreeIdFor } from "../../engine/decider.ts";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import {
  ConstellationOwner,
  ConstellationRuntime,
  type ConstellationRuntimeService,
} from "../runtime.ts";
import { Constellations } from "../service.ts";
import { leadCheckout } from "../leadCheckout.ts";
import { resumeCleanups } from "../transfers/cleanup.ts";
import { withWorktreePreparation } from "../transfers/preparation.ts";
import { TransferStorage } from "../transfers/storage.ts";
import { ConstellationWorktrees } from "../worktrees.ts";
import { posixTest } from "../../platform/testing.ts";
import { CleanupLimits } from "./deadline.ts";
import { CleanupReports } from "./reports.ts";
import { branchExists, git, initRepo } from "./repo.testing.ts";
import { McpBinding } from "../../mcp/binding.ts";
import { constellationTools } from "../../mcp/tools/index.ts";
import { leadDismissedLog } from "../../vulnerabilities/leadDismissed.testing.ts";

const A = TaskId.make("A");

const G = TaskId.make("G");

const WORKER = SessionId.make("w-A");

/** A second Constellation in the same repository, with its own worker. */
const OTHER = ConstellationId.make("c2");

const OTHER_WORKER = SessionId.make("w-B");

const user = { kind: "user" as const };

let dir = "";

let lead = "";

let tree = "";

/** What the stubbed session allocation (the L layer) places for the next dispatch. */
let next: ReadonlyArray<Attempt> = [];

beforeEach(() => {
  dir = newTempDir("cleanup-accept-");
  ({ lead } = initRepo(dir));
  next = [];
});

afterEach(() => {
  removeTempDir(dir);
  removeTempDir(`${lead}.worktrees`);
});

const allocation: ConstellationRuntimeService = {
  prepare: () =>
    Effect.sync(() => ({
      attempts: next,
      newLeadSessionId: null,
      claimProbe: null,
      recordedChecks: [],
    })),
  afterCommit: () => Effect.void,
  resumeWorking: () => Effect.void,
};

const layer = (
  wrap?: (worktrees: ConstellationWorktrees["Service"]) => ConstellationWorktrees["Service"]
) => {
  const worktrees =
    wrap === undefined
      ? ConstellationWorktrees.layer
      : Layer.effect(ConstellationWorktrees, Effect.map(ConstellationWorktrees, wrap)).pipe(
          Layer.provide(ConstellationWorktrees.layer)
        );

  const base = Layer.mergeAll(worktrees, CleanupReports.layer).pipe(
    Layer.provideMerge(TransferStorage.layer(join(dir, "transfers.sqlite"))),
    Layer.provideMerge(EventStore.layerSqlite(join(dir, "state.sqlite"))),
    Layer.provideMerge(Layer.succeed(ConstellationOwner)(HOST))
  );

  return Constellations.layer.pipe(
    Layer.provideMerge(Layer.effect(ConstellationRuntime, withWorktreePreparation(allocation))),
    Layer.provideMerge(base)
  );
};

/** `layer` as a Daemon builds it, taking up the cleanups the last one left. */
const restarted = () => resumeCleanups.pipe(Layer.provideMerge(layer()));

const run = <T, E>(
  effect: Effect.Effect<
    T,
    E,
    Constellations | ConstellationWorktrees | EventStore | TransferStorage
  >,
  wrap?: Parameters<typeof layer>[0]
) => Effect.runPromise(effect.pipe(Effect.provide(layer(wrap))));

const session = (id: SessionId, cwd: string) =>
  new AgentSession({
    id,
    workspaceId: WS,
    harness: "codex",
    title: id,
    cwd,
    worktreeId: null,
    state: "idle",
    permissionMode: "supervised",
    model: null,
    effort: null,
    parentSessionId: null,
    forkedFromTurnId: null,
    harnessCursor: null,
    turnCount: 0,
    contextUsage: null,
    lastError: null,
    createdAt: AT,
    updatedAt: AT,
  });

/** Seeds the Workspace and sessions, starts the graph with `tasks`, and places A's worktree. */
const start = (tasks: ReadonlyArray<TaskDefinition>) =>
  Effect.gen(function* () {
    const store = yield* EventStore;
    yield* store.commit({
      commandId: CommandId.make("seed"),
      decide: () =>
        Effect.succeed([
          DomainEvent.cases.WorkspaceRegistered.make({
            workspace: new Workspace({
              id: WS,
              path: lead,
              name: "test",
              isGitRepo: true,
              worktreeRoot: `${lead}.worktrees`,
              hidden: false,
              registeredAt: AT,
            }),
          }),
          DomainEvent.cases.SessionCreated.make({ session: session(LEAD, lead) }),
          DomainEvent.cases.SessionCreated.make({ session: session(WORKER, lead) }),
          DomainEvent.cases.SessionCreated.make({ session: session(OTHER_WORKER, lead) }),
        ]),
    });
    const planned = yield* plan(CID, tasks);
    tree = planned.placed.worktree;

    return planned;
  });

/** Starts Constellation `id` with `tasks` and places its first Task's worktree. */
const plan = (id: ConstellationId, tasks: ReadonlyArray<TaskDefinition>) =>
  Effect.gen(function* () {
    const graphs = yield* Constellations;
    yield* graphs.command(
      user,
      CommandId.make(`plan-${id}`),
      C.Plan.make({
        constellationId: id,
        start: {
          name: "Build",
          workspaceId: WS,
          leadSessionId: LEAD,
          settings: new ConstellationSettings({}),
        },
        operations: tasks.map((t) => PlanOperation.cases.Add.make({ task: t })),
      })
    );

    const placed = yield* (yield* ConstellationWorktrees).prepare(
      WorktreeRequest.make({
        key: `dispatch:${id}:A`,
        constellationId: id,
        task: tasks[0]!,
        repoPath: lead,
        leadPath: lead,
        branchPrefix: "polaris",
        base: null,
        worktree: null,
        branch: null,
      })
    );

    return { graphs, placed };
  });

/** Dispatches one Task whose Attempt works in `worktree` on `branch`, and claims it at `head`. */
const claim = (
  graphs: Constellations["Service"],
  taskId: TaskId,
  attempt: { id: string; session: SessionId; worktree: string; branch: string; base: string },
  head: string,
  constellationId = CID
) =>
  Effect.gen(function* () {
    next = [
      Attempt.make(
        Struct.assign(draft(taskId, attempt.id, attempt.session), {
          worktree: attempt.worktree,
          branch: attempt.branch,
          base: attempt.base,
        })
      ),
    ];
    yield* graphs.command(
      user,
      CommandId.make(`dispatch-${constellationId}-${taskId}`),
      C.Dispatch.make({ constellationId })
    );
    next = [];
    const id = AttemptId.make(attempt.id);

    const claimed = yield* graphs.command(
      { kind: "session", sessionId: attempt.session },
      CommandId.make(`claim-${constellationId}-${taskId}`),
      C.WorkerClaim.make({
        constellationId,
        attemptId: id,
        claim: report(attempt.branch, head),
      })
    );

    return { id, claimed };
  });

const accept = (
  graphs: Constellations["Service"],
  taskId: TaskId,
  id: AttemptId,
  claimed: ConstellationResult,
  head: string,
  constellationId: ConstellationId
) =>
  graphs.command(
    user,
    CommandId.make(`accept-${constellationId}-${taskId}`),
    C.Review.make({
      constellationId,
      attemptId: id,
      revision: claimed.constellation!.attempts.find((a) => a.id === id)!.revision,
      action: ReviewAction.cases.Accept.make({ mergedHead: head, receipts: [] }),
    })
  );

/** Dispatches, claims and accepts one Task whose Attempt works in `worktree` on `branch`. */
const settle = (
  graphs: Constellations["Service"],
  taskId: TaskId,
  attempt: { id: string; session: SessionId; worktree: string; branch: string; base: string },
  head: string,
  constellationId = CID
) =>
  Effect.gen(function* () {
    const { id, claimed } = yield* claim(graphs, taskId, attempt, head, constellationId);

    return yield* accept(graphs, taskId, id, claimed, head, constellationId);
  });

/** A's worker commits its work in the placed worktree. */
const work = (placed: PreparedWorktree) => {
  writeFileSync(join(placed.worktree, "a.txt"), "work");
  git(placed.worktree, "add", ".");
  git(placed.worktree, "commit", "-q", "-m", "A");

  return git(placed.worktree, "rev-parse", "HEAD");
};

const workerA = (placed: PreparedWorktree) => ({
  id: "a1",
  session: WORKER,
  worktree: placed.worktree,
  branch: placed.branch,
  base: placed.base,
});

/** The review tool's arguments as they cross the transport. */
const asJson = (input: { task: TaskId; revision: number; action: ReviewAction }) =>
  Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Json))(JSON.stringify(input));

const finalA = new TaskDefinition({ id: A, title: "A", brief: "Do A", kind: "task", final: true });

test("accepting the final Task merges, completes, and removes its worktree; the result and status say so", async () => {
  await run(
    Effect.gen(function* () {
      const { graphs, placed } = yield* start([finalA]);
      const store = yield* EventStore;
      const worktreeId = worktreeIdFor(placed.worktree);
      yield* store.commit({
        commandId: null,
        decide: () =>
          Effect.succeed([
            DomainEvent.cases.WorktreeDetected.make({
              worktree: new Worktree({
                id: worktreeId,
                workspaceId: WS,
                path: placed.worktree,
                branch: placed.branch,
                head: placed.base,
                createdBySessionId: WORKER,
                isMain: false,
              }),
            }),
          ]),
      });
      const result = yield* settle(graphs, A, workerA(placed), work(placed));
      expect((yield* store.model).worktrees.has(worktreeId)).toBe(false);

      expect(result.constellation?.state).toBe("completed");
      expect(result.summary).toContain(
        `Worktree cleanup: removed 1, kept 0 (branches kept).\n- removed A ${JSON.stringify(tree)}`
      );
      expect(existsSync(tree)).toBe(false);
      expect(branchExists(lead, placed.branch)).toBe(true);
      expect((yield* graphs.status(user, CID, false)).summary).toContain(
        `- removed A ${JSON.stringify(tree)}`
      );
    })
  );
});

test("accepting the Gate removes the worktree of the Task it merges, not before", async () => {
  await run(
    Effect.gen(function* () {
      const { graphs, placed } = yield* start([
        new TaskDefinition({ id: A, title: "A", brief: "Do A", kind: "task" }),
        new TaskDefinition({ id: G, title: "G", brief: "Check", kind: "gate", deps: [A] }),
      ]);

      const acceptedA = yield* settle(graphs, A, workerA(placed), work(placed));

      expect(acceptedA.summary).not.toContain("Worktree cleanup");
      expect(existsSync(tree)).toBe(true);

      const worktree = yield* Effect.promise(() => leadCheckout(acceptedA.constellation!, lead));

      if (worktree instanceof ConstellationTransferError) throw worktree;

      const head = git(worktree, "rev-parse", "HEAD");
      const branch = git(worktree, "branch", "--show-current");
      const gate = { id: "g1", session: LEAD, worktree, branch, base: head };
      const acceptedG = yield* settle(graphs, G, gate, head);

      expect(acceptedG.summary).toContain(`- removed A ${JSON.stringify(tree)}`);
      expect(existsSync(tree)).toBe(false);
      expect(existsSync(join(worktree, "a.txt"))).toBe(true);
    })
  );
});

test("a removal that fails leaves the completion committed and lists the worktree as kept", async () => {
  await run(
    Effect.gen(function* () {
      const { graphs, placed } = yield* start([finalA]);
      const head = work(placed);
      // Git refuses to remove a checkout with submodule metadata, even when status is clean.
      mkdirSync(join(git(tree, "rev-parse", "--absolute-git-dir"), "modules"));

      const result = yield* settle(graphs, A, workerA(placed), head);

      expect(result.constellation?.state).toBe("completed");
      expect(result.summary).toContain(`- kept A ${JSON.stringify(tree)}: "The removal failed:`);
      expect((yield* graphs.status(user, CID, true)).constellation?.state).toBe("completed");
      expect(result.summary).toContain(
        "working trees containing submodules cannot be moved or removed"
      );
      expect(existsSync(join(tree, "a.txt"))).toBe(true);
    })
  );
});

test("the Lead's review that accepts the final Task lists the Lead's dismissals with the completion", async () => {
  await run(
    Effect.gen(function* () {
      const { graphs, placed } = yield* start([finalA]);
      const store = yield* EventStore;
      const head = work(placed);
      const { claimed } = yield* claim(graphs, A, workerA(placed), head);

      yield* store.commit({
        commandId: null,
        decide: () =>
          Effect.succeed(leadDismissedLog(WS, CID, LEAD, ["The driver binds the term."])),
      });

      const review = constellationTools(
        McpBinding.cases.Lead.make({ constellationId: CID, sessionId: LEAD }),
        graphs
      ).find((tool) => tool.name === "review")!;

      const result = yield* Effect.promise(() =>
        review.call(
          asJson({
            task: A,
            revision: claimed.revision,
            action: ReviewAction.cases.Accept.make({ mergedHead: head, receipts: [] }),
          })
        )
      );

      const said = result.content.map((part) => part.text).join("\n");

      expect(result.isError).not.toBe(true);
      expect((yield* graphs.status(user, CID, true)).constellation?.state).toBe("completed");
      expect(said).toContain(
        'Dismissed by the lead, not the user (1):\n  V-1 (High, False positive): "The driver binds the term."'
      );
    })
  );
});

/** Git status opens every .gitignore: this one keeps it waiting until `feed` ends the read. */
const hangStatus = (worktree: string) => {
  const path = join(worktree, "notes", ".gitignore");
  mkdirSync(join(worktree, "notes"));
  Bun.spawnSync(["mkfifo", path]);

  return {
    feed: () => {
      try {
        closeSync(openSync(path, constants.O_WRONLY | constants.O_NONBLOCK));
      } catch {
        // Nothing reads it now (ENXIO).
      }
    },
  };
};

const fifoTest = posixTest("a FIFO is how git is made to hang");

const within = (checkMs: number, waitMs = checkMs * 10) =>
  Effect.provideService(CleanupLimits, { checkMs, removeMs: checkMs, timeouts: 3, waitMs });

fifoTest("a git that hangs in one Accept's cleanup stalls no other Accept (V-5)", () =>
  run(
    Effect.gen(function* () {
      const { graphs, placed } = yield* start([finalA]);
      const other = yield* plan(OTHER, [finalA]);
      const store = yield* EventStore;
      const head = work(placed);
      const { id, claimed } = yield* claim(graphs, A, workerA(placed), head);
      const status = hangStatus(placed.worktree);

      const hung = yield* Effect.forkChild(accept(graphs, A, id, claimed, head, CID));

      while ((yield* store.model).constellations.get(CID)?.graph.state !== "completed")
        yield* Effect.sleep(5);

      const attempt = { ...workerA(other.placed), id: "b1", session: OTHER_WORKER };
      const accepted = yield* settle(graphs, A, attempt, work(other.placed), OTHER);

      expect(accepted.constellation?.state).toBe("completed");
      expect(hung.pollUnsafe()).toBeUndefined();

      while (hung.pollUnsafe() === undefined) {
        status.feed();
        yield* Effect.sleep(5);
      }

      expect((yield* Fiber.join(hung)).summary).toContain(`- removed A ${JSON.stringify(tree)}`);
    }).pipe(within(600_000))
  )
);

test("overlapping cleanup returns each command's result and status follows commit order", () => {
  const checking = Deferred.makeUnsafe<void>();
  const released = Deferred.makeUnsafe<void>();

  return run(
    Effect.gen(function* () {
      const { graphs, placed } = yield* start([finalA]);
      const head = work(placed);
      const { id, claimed } = yield* claim(graphs, A, workerA(placed), head);
      const accepting = yield* Effect.forkChild(accept(graphs, A, id, claimed, head, CID));
      yield* Deferred.await(checking);

      const archived = yield* graphs.command(
        user,
        CommandId.make("archive"),
        C.SetState.make({
          constellationId: CID,
          action: SetConstellationStateAction.cases.Archive.make({}),
        })
      );

      yield* Deferred.succeed(released, undefined);
      const accepted = yield* Fiber.join(accepting);
      const kept = `- kept A ${JSON.stringify(tree)}: "A Dispatch or another cleanup is using it"`;

      expect(archived.summary).toContain(kept);
      expect(accepted.summary).toContain(`- removed A ${JSON.stringify(tree)}`);
      expect(existsSync(tree)).toBe(false);
      expect((yield* graphs.status(user, CID, false)).summary).toContain(
        `- removed A ${JSON.stringify(tree)}`
      );
    }),
    (worktrees) => ({
      ...worktrees,
      cleanup: (graph, leadPath, candidates, occupancy, ...rest) =>
        worktrees.cleanup(
          graph,
          leadPath,
          candidates,
          {
            ...occupancy,
            // The first occupancy read runs with the worktree lock held.
            read:
              graph.state === "completed"
                ? Deferred.succeed(checking, undefined).pipe(
                    Effect.andThen(Deferred.await(released)),
                    Effect.andThen(occupancy.read)
                  )
                : occupancy.read,
          },
          ...rest
        ),
    })
  );
});

fifoTest("a cleanup whose git never finishes ends at its limit and keeps the worktree (V-5)", () =>
  run(
    Effect.gen(function* () {
      const { graphs, placed } = yield* start([finalA]);
      const head = work(placed);
      const { id, claimed } = yield* claim(graphs, A, workerA(placed), head);
      hangStatus(placed.worktree);

      const accepted = yield* accept(graphs, A, id, claimed, head, CID);

      expect(accepted.summary).toContain(
        `- kept A ${JSON.stringify(tree)}: "The cleanup check failed: git did not finish within 1 s"`
      );
      expect(existsSync(tree)).toBe(true);
    }).pipe(within(1_000))
  )
);

const STILL = "Still being cleaned: 1. Read status for how each ends.";

/** Reads A's Constellation's status until `done` holds for it. */
const statusUntil = (graphs: Constellations["Service"], done: (summary: string) => boolean) =>
  Effect.gen(function* () {
    let summary = (yield* graphs.status(user, CID, false)).summary;

    while (!done(summary)) {
      yield* Effect.sleep(10);
      summary = (yield* graphs.status(user, CID, false)).summary;
    }

    return summary;
  });

fifoTest("an Accept answers while git hangs, and status says how the cleanup ended (V-5)", () =>
  run(
    Effect.gen(function* () {
      const { graphs, placed } = yield* start([finalA]);
      const head = work(placed);
      const { id, claimed } = yield* claim(graphs, A, workerA(placed), head);
      const status = hangStatus(placed.worktree);
      const accepted = yield* accept(graphs, A, id, claimed, head, CID);

      // Answered with git still hanging: nothing has fed it yet, and its limit is 600 s.
      expect(accepted.constellation?.state).toBe("completed");
      expect(accepted.summary).toContain(
        `Worktree cleanup: removed 0, kept 0 (branches kept).\n${STILL}\n- still being cleaned A ${JSON.stringify(tree)}`
      );
      expect((yield* graphs.status(user, CID, false)).summary).toContain(STILL);

      const settled = yield* statusUntil(graphs, (summary) => {
        status.feed();

        return !summary.includes(STILL);
      });

      expect(settled).toContain(`- removed A ${JSON.stringify(tree)}`);
      expect(existsSync(tree)).toBe(false);
    }).pipe(within(600_000, 50))
  )
);

fifoTest("a restart finishes the cleanup its last Daemon was still at (V-5)", async () => {
  await run(
    Effect.gen(function* () {
      const { graphs, placed } = yield* start([finalA]);
      const head = work(placed);
      const { id, claimed } = yield* claim(graphs, A, workerA(placed), head);
      hangStatus(placed.worktree);

      expect((yield* accept(graphs, A, id, claimed, head, CID)).summary).toContain(STILL);
    }).pipe(within(1_000, 50))
  );
  expect(existsSync(tree)).toBe(true);
  rmSync(join(tree, "notes"), { recursive: true });

  await Effect.runPromise(
    Effect.gen(function* () {
      const removed = `- removed A ${JSON.stringify(tree)}`;
      expect(yield* statusUntil(yield* Constellations, (s) => s.includes(removed))).toContain(
        "Worktree cleanup: removed 1, kept 0"
      );
      expect(existsSync(tree)).toBe(false);
    }).pipe(Effect.provide(restarted()))
  );
});
